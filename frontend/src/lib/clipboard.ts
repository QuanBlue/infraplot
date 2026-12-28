/**
 * Copies text and says whether it worked. Browsers offer `navigator.clipboard` only over
 * HTTPS or on localhost, so plain-HTTP installations need the older command.
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied: the older command may still work.
    }
  }
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  // Everything outside an open modal dialog is inert and cannot be selected.
  const host = [...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body;
  host.append(area);
  area.focus({ preventScroll: true });
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
