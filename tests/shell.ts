import type { Page } from "@playwright/test";

/** Opens one of the main menu's menus, such as File, and answers it. */
export async function openMenu(page: Page, name: string) {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menubar", { name: "Main menu" }).getByRole("menuitem", { name, exact: true }).click();
  return page.getByRole("menu", { name, exact: true });
}

/** Opens the tools the dock keeps behind its More button, unless they show already. */
export async function moreTools(page: Page) {
  const more = page.getByRole("button", { name: "More tools" });
  if (await more.getAttribute("aria-expanded") !== "true") await more.click();
}

/** Saves now, from the File menu: a local manuscript also saves itself. */
export async function save(page: Page) {
  const file = await openMenu(page, "File");
  await file.getByRole("menuitem", { name: /^Save (Ctrl|⌘)/u }).click();
}
