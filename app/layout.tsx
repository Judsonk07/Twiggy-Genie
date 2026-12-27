import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Twiggy: order food by asking', template: '%s · Twiggy' },
  description: 'Order food in six Indian cities by chatting with Genie, or from any AI assistant over MCP.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#fdf8f0' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
