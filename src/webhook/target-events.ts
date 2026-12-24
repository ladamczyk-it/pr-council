// The only actions that may start a case: "closed", for one, would open a case for a closed PR.
const allowed = ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited'];

export const parseTargetEvents = (value: string | undefined): Set<string> => {
  const names = value ? value.split(',').map((name) => name.trim()) : allowed;
  const bad = names.find((name) => !allowed.includes(name));

  if (bad !== undefined) {
    throw new Error(`TARGET_EVENTS: "${bad}" is not one of ${allowed.join(', ')}`);
  }

  return new Set(names);
};
