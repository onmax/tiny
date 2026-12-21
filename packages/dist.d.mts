export function createDist(
  script: string,
  options?: { yaml?: boolean; mapper?: boolean },
): {
  ENTRIES: Record<string, string>;
  builtFile: (path: string) => string | undefined;
  stale: () => string | undefined;
  build: () => void;
};
export function registerDistLoader(dist: ReturnType<typeof createDist>): void;
