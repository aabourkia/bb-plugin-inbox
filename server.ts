// The list runs in the app (app.tsx). The server only keeps dismissed
// failures, so every device agrees on them.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const rpcContract = defineRpcContract({
  /** threadId → the time of the failure the user dismissed. */
  dismissals: {
    input: z.null(),
    output: z.record(z.string(), z.number()),
  },
  dismiss: {
    input: z
      .object({
        threadId: z.string().min(1).max(100),
        failedAt: z.number(),
      })
      .strict(),
    output: z.null(),
  },
});

const PREFIX = "dismissed:";

export default function plugin(bb: BbPluginApi) {
  bb.rpc.register(rpcContract, {
    async dismissals() {
      const keys = await bb.storage.kv.list(PREFIX);
      const entries = await Promise.all(
        keys.map(async (key) => [
          key.slice(PREFIX.length),
          await bb.storage.kv.get<number>(key),
        ]),
      );
      return Object.fromEntries(entries) as Record<string, number>;
    },
    async dismiss({ threadId, failedAt }) {
      await bb.storage.kv.set(PREFIX + threadId, failedAt);
      bb.realtime.publish("dismissals", null);
      return null;
    },
  });
}
