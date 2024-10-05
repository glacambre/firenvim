import { EventEmitter } from "./EventEmitter";
import { GlobalSettings, NvimMode } from "./utils/configuration";
import { nonLiteralKeys, addModifier, translateKey, keyFromUnidentified } from "./utils/keys";
import { isChrome } from "./utils/utils";
import type { CursorStyle } from "./renderer";

export class KeyHandler extends EventEmitter<"input", (s: string) => void> {
    private currentMode : NvimMode;
    private composing = false;
    private position = { x: 0, y: 0 };
    constructor(private elem: HTMLElement,
                settings: GlobalSettings,
                private getCursorStyle: () => CursorStyle) {
        super();
        const ignoreKeys = settings.ignoreKeys;
        this.elem.addEventListener("keydown", (evt) => {
            // Leave keys to the IME while it is composing (e.g. Space or
            // Backspace on candidates); keyCode 229 covers browsers that set
            // isComposing late.
            if (evt.isComposing || evt.keyCode === 229) {
                return;
            }
            let evtKey = evt.key;
            if (evtKey === "Unidentified") {
                evtKey = keyFromUnidentified(evt.code, evt.shiftKey) ?? evtKey;
            }
            // This is a workaround for osx where pressing non-alphanumeric
            // characters like "@" requires pressing <A-a>, which results
            // in the browser sending an <A-@> event, which we want to
            // treat as a regular @.
            // So if we're seeing an alt on a non-alphanumeric character,
            // we just ignore it and let the input event handler do its
            // magic. This can only be tested on OSX, as generating an
            // <A-@> keydown event with selenium won't result in an input
            // event.
            // Since coverage reports are only retrieved on linux, we don't
            // instrument this condition.
            /* istanbul ignore next */
            if (evt.altKey && settings.alt === "alphanum" && !/[a-zA-Z0-9]/.test(evtKey)) {
                return;
            }
            // Note: order of this array is important, we need to check OS before checking meta
            const specialKeys : [string, string][] = [["Alt", "A"], ["Control", "C"], ["OS", "D"], ["Meta", "D"]];
            // The event has to be trusted and either have a modifier or a non-literal representation
            if (evt.isTrusted
                && (nonLiteralKeys[evtKey] !== undefined
                    || specialKeys.find(([mod, _]: [string, string]) =>
                                        evtKey !== mod && (evt as any).getModifierState(mod)))) {
                const text = specialKeys.concat([["Shift", "S"]])
                .reduce((key: string, [attr, mod]: string[]) => {
                    if ((evt as any).getModifierState(attr)) {
                        return addModifier(mod, key);
                    }
                    return key;
                }, translateKey(evtKey));

                let keys : string[] = [];
                if (ignoreKeys[this.currentMode] !== undefined) {
                    keys = ignoreKeys[this.currentMode].slice();
                }
                if (ignoreKeys.all !== undefined) {
                    keys.push.apply(keys, ignoreKeys.all);
                }
                if (!keys.includes(text)) {
                    this.emit("input", text);
                    evt.preventDefault();
                    evt.stopImmediatePropagation();
                }
            }
        })

        const acceptInput = ((evt: any) => {
            this.emit("input", evt.target.value);
            evt.preventDefault();
            evt.stopImmediatePropagation();
            evt.target.innerText = "";
            evt.target.value = "";
        }).bind(this);

        this.elem.addEventListener("input", (evt: any) => {
            if (evt.isTrusted && !evt.isComposing) {
                acceptInput(evt);
            } else {
                this.updateComposition();
            }
        });

        // Make the textarea visible when users start using IME - that's the
        // only way we can let them see what they're writing.
        this.elem.addEventListener("compositionstart", () => {
            this.composing = true;
            this.updateComposition();
        });
        // Hide the textarea again when IME stops.
        this.elem.addEventListener("compositionend", () => {
            this.composing = false;
            this.elem.style.cssText = "";
            this.moveTo(this.position.x, this.position.y);
        });

        // On Firefox, Pinyin input method for a single chinese character will
        // result in the following sequence of events:
        // - compositionstart
        // - input (character)
        // - compositionend
        // - input (result)
        // But on Chrome, we'll get this order:
        // - compositionstart
        // - input (character)
        // - input (result)
        // - compositionend
        // So Chrome's input event will still have its isComposing flag set to
        // true! This means that we need to add a chrome-specific event
        // listener on compositionend to do what happens on input events for
        // Firefox.
        // Don't instrument this branch as coverage is only generated on
        // Firefox.
        /* istanbul ignore next */
        if (isChrome()) {
            this.elem.addEventListener("compositionend", (e: CompositionEvent) => {
                acceptInput(e);
            });
        }
    }

    focus() {
        this.elem.focus();
    }

    moveTo(x: number, y: number) {
        this.position = { x, y };
        if (!this.composing) {
            this.elem.style.left = `${x}px`;
            this.elem.style.top = `${y}px`;
        }
    }

    updateComposition() {
        if (!this.composing) {
            return;
        }
        const cursor = this.getCursorStyle();
        const style = this.elem.style;
        style.opacity = "1";
        style.zIndex = "1";
        style.color = cursor.foreground;
        style.backgroundColor = cursor.background;
        style.font = cursor.font;
        const fontSize = parseFloat(window.getComputedStyle(this.elem).fontSize);
        style.fontSize = `${fontSize / window.devicePixelRatio}px`;
        style.lineHeight = `${cursor.height}px`;

        // Modify the width/height of the textarea if need be in order to
        // prevent it from extending past the viewport
        style.whiteSpace = "pre";
        style.width = "0px";
        const width = Math.min(this.elem.scrollWidth + 1, window.innerWidth);
        style.whiteSpace = "pre-wrap";
        style.width = `${width}px`;
        style.height = "0px";
        const height = Math.max(this.elem.scrollHeight, cursor.height);
        style.height = `${height}px`;
        style.left = `${Math.max(0, Math.min(cursor.x, window.innerWidth - width))}px`;
        style.top = `${Math.max(0, Math.min(cursor.y, window.innerHeight - height))}px`;
    }

    setMode(s: NvimMode) {
        this.currentMode = s;
    }
}
