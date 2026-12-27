/** navigator.clipboard exists only over HTTPS and on this computer: whoever needs this page most does not have it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.className = "copy-area";
    // Inside the dialog, when one is open: focus must not leave it.
    const place = [...document.querySelectorAll(".modal")].at(-1) ?? document.body;
    const back = document.activeElement as HTMLElement | null;
    place.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    back?.focus();
    return done;
  }
}
