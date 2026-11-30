import { updateTag } from 'next/cache'

// Used by the e2e tests in `e2e/`. `updateTag` only works in server actions, so
// it's a form the tests submit without JS. It's on its own page so that the
// action doesn't render the page it invalidates, which would write a fresh
// entry regardless of the handler.
export default function Page() {
  return (
    <form
      action={async (formData: FormData) => {
        'use server'
        updateTag(String(formData.get('tag')))
      }}
    >
      <input name="tag" />
      <button>updateTag</button>
    </form>
  )
}
