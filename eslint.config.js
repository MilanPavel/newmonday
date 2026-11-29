import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["web/dist/**"] },
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
);
