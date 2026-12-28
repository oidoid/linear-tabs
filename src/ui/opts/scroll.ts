/** redraws a text box's content, leaving it and the page scrolled as they were. */
export function keepScroll(box: HTMLElement, redraw: () => void): void {
  const {scrollTop, scrollLeft} = box
  const pageScroll = window.scrollY
  redraw()
  box.scrollTop = scrollTop
  box.scrollLeft = scrollLeft
  window.scrollTo({top: pageScroll})
}
