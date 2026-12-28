import { defineConfig } from 'vitest/config';

/**
 * Vitest setup for the sketch geometry layer, the bathroom, kitchen and flooring estimate helpers,
 * the claim follow-up helpers, the todo board helpers, the screen catalog,
 * the contract signature lines, the on-site signing dates, the claim photo viewer's
 * zoom and category helpers, the signature on file on water mitigation documents, the packing item edits, the cheat sheet's views and
 * the shared utils.
 *
 * Deliberately narrow for now. Two constraints shape this config:
 *
 *  1. `include` is scoped to those folders rather than all of `src`. The
 *     project still runs CRA's Jest via `craco test`, and
 *     `src/pages/InsuranceExtraction.test.tsx` is written against that runner.
 *     Widening this glob would make vitest try to own that file too.
 *
 *  2. `globals` stays off. `@types/jest` is a dependency, so its ambient
 *     `describe` / `it` / `expect` declarations are already in scope project
 *     wide; enabling vitest globals would collide with them. Test files import
 *     what they need from 'vitest' explicitly instead, which keeps both
 *     runners able to coexist without touching tsconfig.
 *
 * These tests cover pure functions only — no DOM, no Konva — so the default
 * node environment is correct and fast.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: [
      'src/components/**/sketch/**/*.test.ts',
      'src/components/common/FileGallery/**/*.test.ts',
      'src/components/bathroom-estimate/**/*.test.ts',
      'src/components/contract/**/*.test.ts',
      'src/components/water-mitigation/**/*.test.ts',
      'src/components/cabinet-estimate/**/*.test.ts',
      'src/components/flooring-estimate/**/*.test.ts',
      'src/components/rebuild-estimate/**/*.test.ts',
      'src/components/rebuild/**/*.test.ts',
      'src/components/claim-followup/**/*.test.ts',
      'src/components/todo/**/*.test.ts',
      'src/components/onsite-signing/**/*.test.ts',
      'src/components/field-visit/**/*.test.ts',
      'src/components/client/photo-viewer/**/*.test.ts',
      'src/components/packing-estimate/**/*.test.ts',
      'src/components/cheat-sheet/**/*.test.ts',
      'src/components/pdf-editor/**/*.test.ts',
      'src/constants/**/*.test.ts',
      'src/utils/**/*.test.ts',
    ],
  },
});
