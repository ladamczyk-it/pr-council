// `owner/name`, neither part `.` or `..`: it goes into a GitHub URL.
export const repoPattern = /^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/;
export const shaPattern = /^[0-9a-f]{40}$/;
