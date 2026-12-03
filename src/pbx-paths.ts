export const QUOTA_EXTENSION_PATH = "/88";

// Staged owner-only native subtree. The provider still has to enforce the
// verified owner whitelist on the menu AND every child before any cutover.
export const OWNER_PRIVATE_MENU_PATH = "/0";
export const OWNER_PRIVATE_RADIO_PATH = "/0/1";
export const OWNER_PRIVATE_ASSISTANT_PATH = "/0/2";
export const OWNER_PRIVATE_PILOT_PATH = "/0/3";
export const isOwnerPrivatePath = (base: string, path: string) => {
  const root = base === "/" ? OWNER_PRIVATE_MENU_PATH : base + OWNER_PRIVATE_MENU_PATH;
  return path === root || path.startsWith(root + "/");
};
