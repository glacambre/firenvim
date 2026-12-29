import * as fs from "fs";
import * as path from "path";
import { WebSocketServer } from "ws";
import * as istanbul from "istanbul-lib-coverage";

const BACKGROUND_CONNECTION_TIMEOUT = 60000;
const FRAME_CONNECTION_TIMEOUT = 10000;
const CONTENT_CONNECTION_TIMEOUT = 10000;

const requests = new Map();

function makeRequest(socket: any, func: string, args?: any[]): any {
        return new Promise((resolve, reject) => {
                let reqId = Math.random();
                while (requests.get(reqId) !== undefined) {
                        reqId = Math.random();
                }
                requests.set(reqId, [resolve, reject]);
                socket.send(JSON.stringify({ reqId, funcName: [func], args }));
        });
}

function makeRequestHandler(s: any) {
        return function (m: any) {
                const req = JSON.parse(m.toString());
                switch(req.funcName[0]) {
                        case "resolve": {
                                const [r, _] = requests.get(req.reqId);
                                if (r !== undefined) {
                                        r(...req.args);
                                } else {
                                        console.error("Received answer to unsent request!", req);
                                }
                        }
                        break;
                        case "reject": {
                                const [_, r] = requests.get(req.reqId);
                                if (r !== undefined) {
                                        const err = req.args[0];
                                        const e: any = new Error();
                                        if (err.fileName) {
                                                e.message = `${err.fileName}:`
                                                        + `${err.lineNumber}:`
                                                        + `${err.columnNumber}: `
                                                        + err.message;
                                        } else {
                                                e.message = err.message;
                                        }
                                        e.message += ` (${err.cause})`;
                                        e.name = err.name;
                                        // e.stack = err.stack;
                                        r(e);
                                } else {
                                        console.error("Received rejection to unsent request!", req);
                                }
                        };
                        break;
                        case "pushCoverage":
                                saveCoverageData(req.args[0]);
                                s.send(JSON.stringify({
                                        args: [],
                                        funcName: ["resolve"],
                                        reqId: req.reqId,
                                }));
                        break;
                }
        }
}

let server : WebSocketServer = undefined;
let backgroundSocket : Promise<any> = undefined;
let coverage_dir : string = undefined;
const connectionListeners = new Set<(s: any) => void>();
export function start(port: number, path: string) {
        coverage_dir = path;
        server = new WebSocketServer({ host: "127.0.0.1", port });
        server.on("connection", s => {
                s.on("message", makeRequestHandler(s))
                connectionListeners.forEach(listener => listener(s));
        });
        backgroundSocket = getNextBackgroundConnection();
        return server;
}


// Returns a function that returns a promise that resolves to the next websocket
// whose context matches X, or rejects if there is no such websocket after
// timeout milliseconds.
function getNextXConnection (X: "content" | "frame" | "background", timeout: number) {
        return function () {
                let listener: (socket: any) => void;
                let timeoutId: any;
                const result = new Promise<any>((resolve, reject) => {
                        listener = async socket => {
                                if (await makeRequest(socket, "getContext") === X) {
                                        resolve(socket);
                                }
                        };
                        connectionListeners.add(listener);
                        timeoutId = setTimeout(() => reject(new Error(`No ${X} connection after ${timeout}ms`)), timeout);
                }).finally(() => {
                        clearTimeout(timeoutId);
                        connectionListeners.delete(listener);
                });
                result.catch(() => {});
                return result;
        }
}

export const getNextBackgroundSocket = getNextXConnection("background", BACKGROUND_CONNECTION_TIMEOUT);
export const getNextBackgroundConnection = () => {
        backgroundSocket = getNextBackgroundSocket();
        return backgroundSocket;
};
export const getNextFrameConnection = getNextXConnection("frame", FRAME_CONNECTION_TIMEOUT);
export const getNextContentConnection = getNextXConnection("content", CONTENT_CONNECTION_TIMEOUT);

const covMap = istanbul.createCoverageMap({});
function saveCoverageData(coverageData: string) {
        const data = coverageData.replace(/webpack:\/\/Firenvim\/./g, process.cwd().replace("\\", "/"));
        covMap.merge(JSON.parse(data));
}

export async function pullCoverageData (ws: any) {
        saveCoverageData(await makeRequest(ws, "getCoverageData"));
}

export function updateSettings () {
        return backgroundSocket.then((s : any) => makeRequest(s, "updateSettings"));
};

export function toggleFirenvim () {
        return backgroundSocket.then((s : any) => makeRequest(s, "acceptCommand", ["toggle_firenvim"]));
};

export function browserShortcut (k: string) {
        const command = "send_" + k.slice(1,-1);
        return backgroundSocket.then((s : any) => makeRequest(s, "acceptCommand", [command]));
};

export function forceNvimify () {
        return backgroundSocket.then((s : any) => makeRequest(s, "acceptCommand", ["nvimify"]));
}

export function tryUpdate () {
        return backgroundSocket.then((s : any) => makeRequest(s, "tryUpdate"));
};

export function closeExtraWindows () {
        return backgroundSocket.then((s : any) => makeRequest(s, "closeExtraWindows"));
};

export function getWindowCount () {
        return backgroundSocket.then((s : any) => makeRequest(s, "getWindowCount"));
};

export function getTabCount () {
        return backgroundSocket.then((s : any) => makeRequest(s, "getTabCount"));
};

export function dispatchUntrustedKeyhandlerInput (s: WebSocket) {
        return makeRequest(s, "dispatchUntrustedKeyhandlerInput");
};

export function shutdown () {
        fs.writeFileSync(path.join(coverage_dir, "results"),
                         JSON.stringify(covMap));
        server.close()
}
