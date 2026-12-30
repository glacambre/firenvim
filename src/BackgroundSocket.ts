export const PORT_NAME = "neovim-websocket";
export type ConnectMessage = { port: number, password: string };
export type BackgroundMessage = { type: "open" } | { type: "data", data: ArrayBuffer };

export class BackgroundSocket extends EventTarget {
    private port = browser.runtime.connect({ name: PORT_NAME });

    constructor(port: number, password: string) {
        super();
        this.port.onMessage.addListener((msg: any) => {
            const message = msg as BackgroundMessage;
            if (message.type === "open") {
                this.dispatchEvent(new Event("open"));
            } else {
                this.dispatchEvent(new MessageEvent("message", { data: message.data }));
            }
        });
        this.port.onDisconnect.addListener(() => {
            this.dispatchEvent(new Event("close"));
        });
        const connectMessage: ConnectMessage = { port, password };
        this.port.postMessage(connectMessage);
    }

    public send(data: Uint8Array) {
        this.port.postMessage(data);
    }
}
