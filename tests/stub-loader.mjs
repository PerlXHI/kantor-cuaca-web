// Loader hook: arahkan impor "next/server" di route.js ke stub lokal
// supaya route asli bisa dites di Node tanpa jaringan dan tanpa Next.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return {
      url: new URL("./next-server-stub.mjs", import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
