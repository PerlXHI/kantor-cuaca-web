import "./globals.css";

export const metadata = {
  description:
    "Prediksi Cuaca Cuy — prakiraan hujan live dari beberapa sumber prakiraan dan BMKG resmi, plus radar hujan live.",
  title: "Prediksi Cuaca Cuy",
};

export default function RootLayout({ children }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
