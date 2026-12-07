import { defaultTheme } from "tui";

export const appTheme = {
  ...defaultTheme,
  primary: { bold: true },
  success: { fg: 2 },
  destructive: { fg: 1 },
  warning: { fg: 3 },
  info: {},
  muted: { dim: true },
  heading: { bold: true },
  selected: { inverse: true },
  highlight: { inverse: true },
  selection: { inverse: true },
  link: { underline: true },
  focusBorder: { bold: true },
  active: { bold: true },
  border: {},
  disabled: { dim: true },
};
