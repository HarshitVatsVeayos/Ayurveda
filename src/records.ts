import type { ConsentEvent } from "../shared/consent";
import {
  emptyProfile,
  type Profile,
  type Assessment,
  type CheckIn,
  type Answers,
} from "../shared/domain";

export type Records = {
  profile: Profile;
  assessments: Assessment[];
  checkins: CheckIn[];
  answers: Answers;
  consents?: ConsentEvent[];
};
export const initial: Records = {
  profile: emptyProfile,
  assessments: [],
  checkins: [],
  answers: {},
  consents: [],
};
// Device-only records remain scoped to the current browser and origin.
const store = "personal";
let connection: Promise<IDBDatabase> | undefined;
// Reuse the same open request when multiple components read on startup.
function open() {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("veayos-personal", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}
// Read and update inside one transaction so concurrent tabs cannot drop each other's entries.
export async function records(change?: (previous: Records) => Records | null) {
  const db = await open();
  return new Promise<Records>((resolve, reject) => {
    const tx = db.transaction(store, change ? "readwrite" : "readonly");
    const table = tx.objectStore(store);
    const read = table.get("records");
    let result = initial;
    // Resolve after commit. A successful read alone cannot confirm that a later write or
    // clear succeeded.
    tx.oncomplete = () => resolve(result);
    tx.onabort = () =>
      reject(
        new Error(
          "Could not access your records. Check browser storage and available space.",
        ),
      );
    read.onsuccess = () => {
      result = read.result ?? initial;
      if (!change) return;
      // Reject stale edits with the application message and leave the
      // stored record intact. An uncaught callback error loses its cause.
      let next: Records | null;
      try {
        next = change(result);
      } catch (error) {
        reject(error);
        tx.abort();
        return;
      }
      // Only an explicit null result requests deletion. Consent is still required for all
      // replacement records.
      if (next === null) {
        table.clear();
        result = initial;
        return;
      }
      if (!next.profile.consent && !result.profile.consent) {
        tx.abort();
        return;
      }
      result = next;
      table.put(next, "records");
    };
  });
}
