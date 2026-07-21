import './globals.css';

export const metadata = {
  title: 'Acme Cloud – Support Assistant',
  description: 'Anonymous AI support with Salesforce live-agent handoff',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
