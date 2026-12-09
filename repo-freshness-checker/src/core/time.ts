export type Sleep = (
  seconds: number,
  signal?: AbortSignal | null,
) => Promise<void>;

export const sleep: Sleep = (seconds, signal) => {
  const milliseconds = Math.max(0, seconds * 1000);
  if (
    milliseconds === 0 ||
    (signal !== null && signal !== undefined && signal.aborted)
  )
    return Promise.resolve();
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      if (signal !== null && signal !== undefined)
        signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    if (signal !== null && signal !== undefined)
      signal.addEventListener("abort", finish, { once: true });
  });
};
