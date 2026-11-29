/**
 * Vietnamese with its diacritics removed. Two steps, because Vietnamese needs both:
 * NFD splits `ắ` into `a` + combining marks (the horn, U+031B, included) which the range
 * strip then removes, but `đ`/`Đ` are their own code points with nothing to decompose and
 * have to be mapped by hand. Case is kept; a caller that matches lowercases on top.
 */
export function foldDiacritics(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}
