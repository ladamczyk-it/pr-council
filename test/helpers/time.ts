export const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000);

export const minutesAgo = (minutes: number, seconds = 0) =>
  secondsFromNow(-(minutes * 60 + seconds));
