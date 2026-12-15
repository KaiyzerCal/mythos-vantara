// Does this message actually ask for an image? Chat used to fire image generation on any message containing words like
// "generate", "draw", "render", "imagine", "show me" or "photo of", so a long message that merely talked about photos or
// AI-generated content got a picture back instead of an answer. Now it takes an explicit request to make a visual, in a
// short message, with no "don't" or "no images" in it.

const VISUAL = "(?:image|picture|pic|photo|photograph|illustration|drawing|painting|sketch|logo|poster|portrait|artwork|graphic|icon|wallpaper|meme|diagram|infographic|mockup|render)s?";
// "make/generate/create/draw/design ... an image of", with up to a few words between (e.g. "generate me a quick logo").
const MAKE_VISUAL = new RegExp(`\\b(?:generate|create|make|produce|render|design|draw|paint|sketch|illustrate|whip up)\\b(?:\\s+\\S+){0,5}?\\s+${VISUAL}\\b`, "i");
// "draw/paint/sketch me a ..." and "illustrate ..." need no noun.
const DRAW_VERB = /\b(?:draw|paint|sketch|illustrate)\s+(?:me\s+|us\s+)?(?:a|an|the|my|our)\b/i;
const NEGATED = /\b(?:don'?t|do not|never|no|without|stop|avoid|instead of|not)\b[^.?!\n]{0,40}\b(?:image|images|picture|pictures|photo|photos|draw|drawing|generate|generating|illustration)/i;
const MAX_LEN = 280;

export function isImageRequest(text: string): boolean {
  const t = (text ?? "").trim();
  if (!t || t.length > MAX_LEN) return false;
  if (NEGATED.test(t)) return false;
  return MAKE_VISUAL.test(t) || DRAW_VERB.test(t);
}
