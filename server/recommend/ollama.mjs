const OLLAMA_HOST = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
export const OLLAMA_MODEL =
  process.env.OLLAMA_RECOMMEND_MODEL || process.env.OLLAMA_MODEL || "qwen2.5:3b";

export function extractJsonValue(text) {
  const s = String(text ?? "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : s;
  const objStart = body.indexOf("{");
  const arrStart = body.indexOf("[");
  let start = -1;
  let end = -1;
  if (arrStart >= 0 && (objStart < 0 || arrStart < objStart)) {
    start = arrStart;
    end = body.lastIndexOf("]");
  } else {
    start = objStart;
    end = body.lastIndexOf("}");
  }
  if (start < 0 || end <= start) throw new Error("no JSON in model output");
  return JSON.parse(body.slice(start, end + 1));
}

export function extractJsonObject(text) {
  const value = extractJsonValue(text);
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  throw new Error("expected JSON object in model output");
}

export function extractPicks(text) {
  const value = extractJsonValue(text);
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.picks)) return value.picks;
  throw new Error("expected picks array in model output");
}

export async function ollamaGenerate(prompt, { temperature = 0.1, numPredict = 512 } = {}) {
  const res = await fetch(`${OLLAMA_HOST}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      prompt,
      stream: false,
      options: { temperature, num_predict: numPredict },
    }),
  });
  if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
  const data = await res.json();
  const out = (data?.response || "").trim();
  if (!out) throw new Error("empty ollama response");
  return out;
}
