import { after } from "next/server";

import { chatClient } from "@/lib/assistant/chat/model";
import { answerMessage } from "@/lib/assistant/converse";
import { readJsonBody, requireSignupsAdminAuthorization, signupsFailure, signupsJson, signupsWriteFailure } from "@/lib/signups/admin-auth";

export const dynamic = "force-dynamic";
/** The same as GIVE_UP_AFTER_SECONDS in converse.ts. Two tries of 20 seconds and the reads fit in it. */
export const maxDuration = 60;

// POST { messageId, said, turns }: what staff typed or tapped, with what is still being discussed. Answers with a change
// card, a question, or what it can't do. Writes nothing to a form. The same message id again gives the same card.

export async function POST(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true, requireAssistant: true });
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  try {
    const result = await answerMessage(auth.context, body, { client: chatClient(), now: new Date(), later: (work) => after(work) });
    return result.ok ? signupsJson(result.reply) : signupsWriteFailure(result);
  } catch {
    // Without the error itself: nothing may put staff's words in a log.
    console.error(JSON.stringify({ event: "signups_assistant.chat_failed", reason: "server_error", status: null }));
    return signupsFailure("ASSISTANT_DOWN", 503);
  }
}
