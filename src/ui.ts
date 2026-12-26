type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Creates an element. `on…` props are listeners; the rest are properties or attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Props = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    else if (key in el && key !== "list" && key !== "style") (el as unknown as Props)[key] = value;
    else el.setAttribute(key, String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

export function toast(message: string, isError = false) {
  const el = h("div", { className: isError ? "toast error" : "toast" }, message);
  document.getElementById("toasts")!.append(el);
  setTimeout(() => el.remove(), isError ? 9000 : 4000);
}

/** Shows a modal and resolves with the value of the button used, or "" if dismissed. */
export function modal(title: string, body: Child[], buttons: HTMLButtonElement[]): Promise<string> {
  const dialog = h("dialog", {},
    h("form", { method: "dialog" }, h("h2", {}, title), ...body, h("div", { className: "actions" }, ...buttons)));
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue);
    });
  });
}

export const choice = (label: string, value: string, className = "") =>
  h("button", { type: "submit", value, className }, label);

export async function askPassword(title: string, wrong: boolean): Promise<string | null> {
  const input = h("input", { type: "password", autofocus: true, "aria-label": "Password" });
  // The first button is what Enter presses, so "Open" comes first here.
  const answer = await modal(title,
    [h("p", {}, wrong ? "That password didn't work. Try again." : "This PDF is protected. Enter its password to open it."), input],
    [choice("Open", "ok", "primary"), choice("Cancel", "")]);
  return answer === "ok" ? input.value : null;
}
