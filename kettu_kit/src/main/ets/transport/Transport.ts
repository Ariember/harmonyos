// Platform-agnostic transport contracts for direct LAN TCP and relay WebSockets.

export interface FrameTransport {
  send(frame: Uint8Array): Promise<void>;
  close(code?: number, reason?: string): void;
  onFrame(handler: (frame: Uint8Array) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
}

export interface TransportDialer {
  dialDirect(host: string, port: number): Promise<FrameTransport>;
  dialRelay(relayOrigin: string, hostId: string, token: string | null, onDrain?: (origin: string) => void,
    expectedPin?: string): Promise<FrameTransport>;
}
