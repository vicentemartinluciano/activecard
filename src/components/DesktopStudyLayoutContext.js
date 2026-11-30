import { createContext, useContext } from "react";

export const DesktopStudyLayoutContext = createContext(null);

export function useDesktopStudyLayout() {
  return useContext(DesktopStudyLayoutContext);
}
