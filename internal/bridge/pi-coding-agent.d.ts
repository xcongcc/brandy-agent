declare module "@earendil-works/pi-coding-agent" {
  export interface ExtensionAPI {
    registerCommand(
      name: string,
      spec: { description: string; handler: (args: string, ctx: unknown) => unknown },
    ): void;
    on(event: string, handler: (event: any, ctx: any) => unknown): void;
    getActiveTools(): string[] | null;
    setActiveTools(tools: string[]): void;
    registerTool(tool: {
      name: string;
      label: string;
      description: string;
      defaultActive?: boolean;
      parameters: unknown;
      execute: (toolCallId: string, params: any, ...rest: any[]) => Promise<unknown>;
    }): void;
    appendEntry(customType: string, data: unknown): void;
    sendMessage(
      message: { customType: string; content: string; display: boolean; details?: unknown },
      options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
    ): void;
    setSessionName(name: string): void;
    getSettings(): any;
  }
}
