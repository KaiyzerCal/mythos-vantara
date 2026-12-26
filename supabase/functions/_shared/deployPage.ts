// The writing half of the deploy_page action: what to ask the model for, and what counts as a page. Pure, no imports.

export const PAGE_PROMPT = `You write one complete, self-contained web page.
Reply with the HTML only: start with <!DOCTYPE html> and end with </html>. No commentary, no code fences.
Put all CSS in a <style> tag. Make it responsive and readable on a phone. No external scripts.
Do not invent prices, phone numbers, addresses, reviews or testimonials; leave them out unless the brief gives them.
Never ask for passwords or payment details. Keep it under 250 lines.`;

/** The HTML document inside a model reply. Throws rather than publishing a cut-off or chatty answer. */
export function extractHtml(reply: string): string {
  const lower = reply.toLowerCase();
  const start = Math.max(lower.indexOf("<!doctype html"), 0);
  const from = lower.startsWith("<!doctype html", start) ? start : lower.indexOf("<html");
  const end = lower.lastIndexOf("</html>");
  if (from < 0 || end < from) throw new Error("The page came back incomplete, so nothing was published. Ask again, or for a shorter page.");
  return reply.slice(from, end + "</html>".length);
}
