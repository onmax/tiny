export function readMessages(receive: (body: string) => void): (chunk: Buffer) => void;
export function serve(handle: (method: string, params: any) => unknown): void;
