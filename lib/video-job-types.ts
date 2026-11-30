export type VideoStage = 'preparing' | 'uploading' | 'processing';
/** After it's been handed over to be posted, how it turned out. */
export type VideoOutcome = 'live' | 'held' | 'rejected' | 'failed';

export type VideoJob = {
  id: string;
  ownerId: string | null;
  stage: VideoStage;
  /** 0..1 within the stage. */
  progress: number;
  sentBytes: number;
  totalBytes: number;
  /** It will be posted by itself once it's ready. */
  handed: boolean;
  outcome: VideoOutcome | null;
};

export type Sending = {
  id: string;
  /** The server knows about it (so it can be told what to post). */
  started: Promise<void>;
  /** All uploaded. */
  sent: Promise<void>;
  cancel: () => void;
};
