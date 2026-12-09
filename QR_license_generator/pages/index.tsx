import dynamic from 'next/dynamic';
import Head from 'next/head';

// The app uses the Electron bridge, so it renders on the client only.
const App = dynamic(() => import('../renderer/App'), { ssr: false });

export default function Home() {
  return (
    <>
      <Head>
        <title>Self-Learning Support Program – QR License Number Generator</title>
      </Head>
      <App />
    </>
  );
}
