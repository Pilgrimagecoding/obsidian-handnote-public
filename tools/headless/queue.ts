import { NoteError } from './vault';

// One permit per renderer. Waiting requests hold only their validated arguments.
// Never relinquish an active permit until the aborted task has finished cleanup.
export class ReadQueue {
  private active = false;
  private waiting = new Set<() => void>();
  constructor(private capacity=16, private waitMs=45000, private runMs=30000) {}

  async run<T>(client:AbortSignal, task:(signal:AbortSignal)=>Promise<T>) {
    const start = performance.now();
    const cancelled = new NoteError('Request cancelled.');
    if (client.aborted) throw cancelled;
    if (this.active) {
      if (this.waiting.size>=this.capacity) throw new NoteError('Queue full. Wait for outstanding calls or request a smaller batch.');
      await new Promise<void>((resolve,reject)=>{
        const clear = () => {
          clearTimeout(timer);
          this.waiting.delete(resume);
          client.removeEventListener('abort',abort);
        };
        const abort = () => {clear(); reject(cancelled);};
        const resume = () => {clear(); resolve();};
        const timer = setTimeout(()=>{clear();reject(new NoteError('Queue wait timed out. Reduce parallel requests.'));},this.waitMs);
        this.waiting.add(resume);
        client.addEventListener('abort',abort,{once:true});
      });
    }
    this.active=true;
    const begin = performance.now();
    const timeout = new AbortController();
    const timer = setTimeout(()=>timeout.abort(new NoteError('Execution timed out. Try a smaller region or layer=ink.')),this.runMs);
    const signal = AbortSignal.any([client,timeout.signal]);
    try {
      signal.throwIfAborted();
      const value = await task(signal);
      signal.throwIfAborted();
      return {value,waitMs:Math.round(begin-start),runMs:Math.round(performance.now()-begin)};
    } catch (e) {
      if (client.aborted) throw cancelled;
      if (timeout.signal.aborted) throw timeout.signal.reason;
      throw e;
    } finally {
      clearTimeout(timer);
      const next=this.waiting.values().next().value;
      if (next) next(); else this.active=false;
    }
  }
}
