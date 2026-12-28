// Test-only re-exports of small pure helpers (kept out of the components' public surface).
import { writeHeightFeet, writeHeightInches } from "@/studio/shell/editors";
export { setAt } from "@/studio/shell/model";
export const writeHeightFeetForTests = { feet: writeHeightFeet, inches: writeHeightInches };
