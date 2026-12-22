import catalog from "../shared/catalog.json";
import { library } from "../shared/library";
// Fetch the compact index on first use and only decompress matching volumes.
export const searchBooks = library(async (name) => {
  // The catalog is bundled and does not need a separate network request.
  if (name === "catalog") return catalog;
  const response = await fetch("/library/" + name + ".bin");
  if (!response.ok || !response.body)
    throw new Error("Library unavailable. Please retry.");

  // Some hosts decompress before delivering bytes. Use the signature to avoid decoding twice.
  const bytes = new Uint8Array(await response.arrayBuffer());
  const blob = new Blob([bytes]);
  return bytes[0] === 31 && bytes[1] === 139
    ? new Response(
        blob.stream().pipeThrough(new DecompressionStream("gzip")),
      ).json()
    : JSON.parse(await blob.text());
});
