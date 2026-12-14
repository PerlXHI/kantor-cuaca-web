// Stub next/server untuk tes route di Node polos (tanpa server Next).
// NextResponse.json mengembalikan { status, body } yang bisa diasertasi.
export const NextResponse = {
  json(body, init = {}) {
    return { status: init.status || 200, body, json: async () => body };
  },
};
