/** A prover loader whose loads the test settles by hand. */
export function controlledLoaders() {
  const requested: string[] = [];
  const fetched: number[] = [];
  const pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  return {
    requested,
    fetched,
    pending,
    proverLoader: (scheme: { id: number; key: string }) => {
      requested.push(scheme.key);
      const fn = () => {
        fetched.push(scheme.id);
        return new Promise<unknown>((resolve, reject) => {
          pending.set(scheme.id, { resolve: () => resolve({ scheme: scheme.id }), reject });
        });
      };
      return Object.assign(fn, { prefetch: "on-demand" as const });
    },
    reset() {
      requested.length = 0;
      fetched.length = 0;
      pending.clear();
    },
  };
}
