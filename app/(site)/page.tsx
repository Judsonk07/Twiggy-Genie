import Link from 'next/link';
import { redirect } from 'next/navigation';
import { VegMark } from '@/components/ui/icons';
import { pageUser } from '@/lib/http/page';

const PROMISES = [
  ['Your allergens are locked out', 'Tell us once. A dish with your allergen cannot enter your cart, whichever assistant is ordering.'],
  ['Nothing without your yes', 'You always see the items, total, address and time first. Orders above ₹2,000 need a second yes.'],
  ['The menu price is the price', 'No delivery fee, no packing fee, no surprises. Under ₹300 means under ₹300.'],
];

export default async function Home() {
  const { userId } = await pageUser();
  if (userId) redirect('/chat');
  return (
    <main className="flex-1">
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pb-16 pt-8 sm:px-6 lg:grid-cols-[1.1fr_1fr] lg:pt-16">
        <div>
          <h1 className="text-5xl leading-[1.02] sm:text-7xl">Say what you feel like eating.</h1>
          <p className="mt-6 max-w-lg text-lg text-muted">
            Genie finds it, checks it against your diet and allergies, and orders after you say yes. Use it here, or from Claude, Cursor and any other assistant that speaks MCP.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/signup" className="btn-main">Start ordering</Link>
            <Link href="/login" className="btn-plain">I have an account</Link>
          </div>
          <p className="mt-6 text-sm text-muted">Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune</p>
        </div>
        <figure className="rounded-[2rem] bg-beet p-5 text-white sm:p-8">
          <figcaption className="mb-4 text-sm text-white/85">How an order goes</figcaption>
          <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-white px-4 py-3 text-ink">something spicy under ₹300 in 30 minutes, no peanuts</p>
          <div className="mt-4 rounded-2xl rounded-bl-sm bg-page p-4 text-ink">
            <p>I found a safe match nearby. Here is the order:</p>
            <p className="mt-3 flex items-center gap-2 border-y border-line py-3 font-semibold"><VegMark type="veg" /> One dish, with the final price</p>
            <p className="mt-3 text-sm text-muted">Your address, the total and the delivery time are always shown here.</p>
            <p className="mt-3 font-semibold">Shall I place it?</p>
          </div>
          <p className="ml-auto mt-4 w-fit rounded-2xl rounded-br-sm bg-white px-4 py-3 text-ink">haan, kar do</p>
        </figure>
      </section>
      <section className="border-t border-line bg-card">
        <ul className="mx-auto grid max-w-6xl gap-8 px-4 py-14 sm:px-6 md:grid-cols-3">
          {PROMISES.map(([title, text]) => <li key={title}><h2 className="text-xl">{title}</h2><p className="mt-2 text-muted">{text}</p></li>)}
        </ul>
      </section>
    </main>
  );
}
