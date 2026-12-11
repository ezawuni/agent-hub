import type { Register } from 'claude-code'

import { dashboard, dashboardStart } from './dashboard'
import { link, linkStart } from './link'
import { polishStart, polishSubmit, polisher } from './polish'
import { routeSubmit, router, routerStart } from './router'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Each feature starts on its own, so one refusal leaves the others working.
    const started = await Promise.allSettled([routerStart($), polishStart($), linkStart($), dashboardStart($)])
    const failed = started.filter(one => one.status === 'rejected')
    if (failed.length > 0) {
      $.ui.toast(`agent-hub: ${failed.length} part(s) did not start. ${String((failed[0] as PromiseRejectedResult).reason).slice(0, 120)}`)
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const text = await polishSubmit($, e)
    await routeSubmit($, { ...e, text })
    return next(text === e.text ? e : { ...e, text })
  })

  router(on)
  polisher(on)
  link(on)
  dashboard(on)
}
