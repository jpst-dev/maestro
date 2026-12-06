export type Project = {
  id: string;
  name: string;
  path: string;
  color: string;
  mono: string;
};

export type SessionStatus = "working" | "waiting" | "done";

export type Session = {
  id: string;
  projectId: string;
  title: string;
  status: SessionStatus;
  branch: string | null;
  error?: string;
};
