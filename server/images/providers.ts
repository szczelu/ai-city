import { Resvg } from '@resvg/resvg-js';
import { env, type ImageRoute } from '../config.ts';

export type Aspect = '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
export interface GenerateArgs { route: ImageRoute; prompt: string; aspect: Aspect; signal: AbortSignal }
export interface GeneratedImage { bytes: Buffer; mime: string; ext: 'png' | 'jpg' | 'webp' }

export const hasKey = (p: 'openai' | 'gemini') => (p === 'openai' ? !!env.openaiKey : !!env.geminiKey);
export const imageMock = () => env.imageMode === 'mock';

function extFor(mime: string): GeneratedImage['ext'] {
  return mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
  });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { throw new Error(`Odpowiedź ${res.status} nie jest JSON-em: ${text.slice(0, 200)}`); }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${json?.error?.message ?? text.slice(0, 300)}`);
  return json;
}

/** OpenAI GPT Image: POST /v1/images/generations, obraz w data[0].b64_json. */
async function openai(a: GenerateArgs): Promise<GeneratedImage> {
  const size = a.aspect === '1:1' ? '1024x1024' : a.aspect === '4:3' || a.aspect === '16:9' ? '1536x1024' : '1024x1536';
  const json = await postJson(`${env.openaiBase}/images/generations`, { authorization: `Bearer ${env.openaiKey}` }, {
    model: a.route.model, prompt: a.prompt, size, quality: a.route.quality ?? 'medium', n: 1, output_format: 'png',
  }, a.signal);
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI nie zwróciło obrazu (brak data[0].b64_json).');
  return { bytes: Buffer.from(b64, 'base64'), mime: 'image/png', ext: 'png' };
}

/** Gemini (Nano Banana): POST models/{model}:generateContent, obraz w parts[].inlineData. */
async function gemini(a: GenerateArgs): Promise<GeneratedImage> {
  const json = await postJson(`${env.geminiBase}/models/${encodeURIComponent(a.route.model)}:generateContent`, { 'x-goog-api-key': env.geminiKey }, {
    contents: [{ role: 'user', parts: [{ text: a.prompt }] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: a.aspect } },
  }, a.signal);
  const parts: any[] = json?.candidates?.[0]?.content?.parts ?? [];
  const img = parts.map((p) => p.inlineData ?? p.inline_data).find((d) => d?.data);
  if (!img) {
    const why = json?.candidates?.[0]?.finishReason ?? json?.promptFeedback?.blockReason ?? 'brak obrazu w odpowiedzi';
    throw new Error(`Gemini nie zwróciło obrazu (${why}).`);
  }
  const mime = img.mimeType ?? img.mime_type ?? 'image/png';
  return { bytes: Buffer.from(img.data, 'base64'), mime, ext: extFor(mime) };
}

const escXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!));

/** Tryb DEMO: obrazek-zaślepka z treścią promptu (bez kosztów zewnętrznych API). */
async function mock(a: GenerateArgs): Promise<GeneratedImage> {
  const words = a.prompt.split(/\s+/);
  const lines: string[] = [];
  for (const w of words) {
    if (!lines.length || (lines.at(-1)! + ' ' + w).length > 46) lines.push(w); else lines[lines.length - 1] += ' ' + w;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a0010"/><stop offset="1" stop-color="#0b1a2e"/></linearGradient></defs>
    <rect width="768" height="768" fill="url(#g)"/>
    <rect x="24" y="24" width="720" height="720" fill="none" stroke="#ff2a4d" stroke-width="4" rx="24"/>
    <text x="48" y="90" font-family="DejaVu Sans, sans-serif" font-size="34" fill="#ffffff" font-weight="bold">DEMO · ${escXml(a.route.provider)}/${escXml(a.route.model)}</text>
    ${lines.slice(0, 14).map((l, i) => `<text x="48" y="${160 + i * 38}" font-family="DejaVu Sans, sans-serif" font-size="26" fill="#2de2ff">${escXml(l)}</text>`).join('')}
  </svg>`;
  await new Promise((r) => setTimeout(r, 150));
  return { bytes: Buffer.from(new Resvg(svg, { font: { loadSystemFonts: true } }).render().asPng()), mime: 'image/png', ext: 'png' };
}

export async function generate(a: GenerateArgs): Promise<GeneratedImage> {
  if (imageMock()) return mock(a);
  return a.route.provider === 'openai' ? openai(a) : gemini(a);
}
