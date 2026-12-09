import "./globals.css";

export const metadata = {
  description:
    "Kantor Cuaca — prakiraan cuaca live dari Open-Meteo (konsensus 5 model) dan BMKG resmi, plus radar hujan live.",
  title: "Kantor Cuaca",
};

export default function RootLayout({ children }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
