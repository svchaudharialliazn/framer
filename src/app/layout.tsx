import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Reframe',
  description:
    'Upload a screen-recording of a website and get back an AI-generated build prompt, structured study notes, and detected tech/visual effects.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
