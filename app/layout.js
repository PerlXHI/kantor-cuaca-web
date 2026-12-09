import { Barlow, Oswald } from "next/font/google";
import "./globals.css";

const oswald = Oswald({
  subsets: ["latin", "latin-ext"],
  variable: "--font-display",
  weight: ["600", "700"],
  display: "swap",
});

const barlow = Barlow({
  subsets: ["latin", "latin-ext"],
  variable: "--font-sans",
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata = {
  description:
    "Prediksi Cuaca Cuy — prakiraan hujan live dari beberapa sumber prakiraan dan BMKG resmi, plus radar hujan live.",
  title: "Prediksi Cuaca Cuy",
};

export default function RootLayout({ children }) {
  return (
    <html lang="id" className={`${oswald.variable} ${barlow.variable}`}>
      <body>{children}</body>
    </html>
  );
}
