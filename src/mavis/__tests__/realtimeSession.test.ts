import { describe, it, expect } from "vitest";
import { buildRealtimeSessionBody, DEFAULT_REALTIME_MODEL } from "../../../supabase/functions/_shared/realtimeSession";

describe("buildRealtimeSessionBody (GA shape, confirmed against the live API)", () => {
  const body = buildRealtimeSessionBody({ model: "gpt-realtime-2.1", instructions: "hi", tools: [{ type: "function", name: "t" }] });
  it("wraps everything in session with type realtime", () => {
    expect(Object.keys(body)).toEqual(["session"]);
    expect(body.session.type).toBe("realtime");
    expect(body.session.model).toBe("gpt-realtime-2.1");
  });
  it("nests voice under audio.output and transcription and turn detection under audio.input", () => {
    expect(body.session.audio.output.voice).toBe("alloy");
    expect(body.session.audio.input.transcription.model).toBe("whisper-1");
    expect(body.session.audio.input.turn_detection.type).toBe("server_vad");
  });
  it("passes tools through and defaults to a model the key is known to offer", () => {
    expect(body.session.tools).toHaveLength(1);
    expect(DEFAULT_REALTIME_MODEL).toBe("gpt-realtime-2.1");
  });
});
