/** An error whose message is written for the person using the app. */
export class UserError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export function messageOf(error: unknown): string {
  if (error instanceof UserError) return error.message;
  const e = error as NodeJS.ErrnoException;
  const where = e?.path ? `: ${e.path}` : "";
  switch (e?.code) {
    case "ENOENT": return `File or folder not found${where}`;
    case "EACCES": case "EPERM": return `Permission denied${where}`;
    case "EEXIST": return `Already exists${where}`;
    case "ENOSPC": return "The disk is full";
    case "ENOTEMPTY": return `Folder is not empty${where}`;
  }
  return error instanceof Error ? error.message : String(error);
}
