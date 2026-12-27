import Link from 'next/link';

export default function NotFound() {
  return <main className="mx-auto max-w-md px-4 py-24 text-center"><h1 className="text-3xl">This page is not on the menu</h1><Link href="/" className="btn-main mt-6">Back to Twiggy</Link></main>;
}
