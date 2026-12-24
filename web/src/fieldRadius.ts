// Percentage radii make ellipses. Resizable fields need the same pixel radius on both axes.
export function fieldRadius(field: HTMLElement | null) {
  if (!field) return
  const observer = new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.borderBoxSize[0]
    const radius = Math.min(inlineSize, blockSize) / 4
    field.style.borderRadius = `${radius}px`
    if (field instanceof HTMLTextAreaElement) field.style.paddingInline = `${Math.max(12, radius / 2)}px`
  })
  observer.observe(field, { box: 'border-box' })
  return () => observer.disconnect()
}
