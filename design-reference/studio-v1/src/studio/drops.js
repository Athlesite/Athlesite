/*
 * Athlesite Studio — drop or paste a photo anywhere (v1.15, CFul's ask after making a page).
 *
 * One place decides where a photo goes, for the page preview, the panel and paste alike:
 *   resolve({ section, item }, count) → { kind, i, label }   what that spot would do, said before letting go
 *   put(target, files)                                       does it (undoable), and says where it went
 * A spot with no photo of its own uses the photo the page is missing most: the cover, then the Gallery.
 * The changes themselves are the editors' own (S.photoInput), so a drop and the button always do the same thing.
 */
(function () {
  const A = window.Athlesite, S = A.studio, store = S.store;
  const get = () => store.get(), private_ = (k) => (A.PRIVATE_SECTIONS || []).includes(k);
  const cover = (n) => ({ kind: 'cover', label: get().data.heroPhotoUrl ? 'Drop to replace your cover photo' : 'Drop to use as your cover photo', n });
  const FULL = S.photoInput.GALLERY_MAX;
  const add = (n) => (get().data.gallery.length >= FULL ? { kind: '', label: `Your Gallery is full (it holds ${FULL} photos)`, n } : { kind: 'gallery', label: n > 1 ? `Drop to add ${n} photos to your Gallery` : 'Drop to add to your Gallery', n });

  function resolve({ section = '', item = '' } = {}, n = 1) {
    const d = get().data, [list, index] = String(item || '').split(':'), i = +index;
    if (list === 'gallery' && d.gallery[i] && n === 1) return { kind: 'swap', i, label: 'Drop to swap this photo', n };
    if (list === 'highlightLinks' && d.highlightLinks[i]) return { kind: 'poster', i, label: `Drop to put it on ${d.highlightLinks[i].label ? `“${d.highlightLinks[i].label}”` : 'this video'}`, n };
    if (section === 'cover') return cover(n);
    if (section === 'gallery') return add(n);
    if (section === 'film') {
      if (d.highlightLinks.length === 1) return resolve({ item: 'highlightLinks:0' }, n);
      return { kind: '', label: d.highlightLinks.length ? 'Drop it on one of your videos' : 'Add a video first, then drop its picture on it', n };
    }
    return d.heroPhotoUrl || n > 1 ? add(n) : cover(n);
  }

  /** For a drag: a saved page opens anywhere, and Preview takes no photos (`spot` is null there). */
  function over(spot, dt) {
    if ([...dt.items].some((x) => x.kind === 'file' && /json/.test(x.type))) return { kind: 'page', label: 'Drop to open this page' };
    return spot ? resolve(spot, count(dt)) : { kind: '', label: 'Go back to Edit to add photos' };
  }

  function put(target, files) {
    // A folder's worth can have other things in it: where one photo fits, the first photo is the one that counts.
    const every = [...files], photos = every.filter((f) => /^image\//.test(f.type)), list = photos.length ? photos : every;
    if (!list.length) return;
    if (!target || !target.kind) { S.toast(target ? target.label.replace(/^Drop it/, 'Drop the photo').replace(/([^.])$/, '$1.') : 'That can’t go there.', { error: true }); return; }
    const say = (words, key) => S.toast(words + (key && private_(key) ? ' It isn’t public yet.' : ''));
    if (target.kind === 'cover') S.photoInput.toCover(list, () => say(list.length > 1 ? 'The first photo is your cover now. Drop the others on your Gallery.' : 'That’s your cover photo now, fitted to keep you in frame.'));
    if (target.kind === 'gallery') S.photoInput.toGallery(list, (n) => say(n > 1 ? `${n} photos added to your Gallery.` : 'Photo added to your Gallery.', 'gallery'));
    if (target.kind === 'swap') S.photoInput.swapGallery(list, target.i, () => say('Photo swapped.', 'gallery'));
    if (target.kind === 'poster') S.photoInput.toPoster(list, target.i, () => say('Picture added to that video. Published pages don’t show it yet.'));
  }

  /** Photos (or anything from a folder) in a drag or on the clipboard; not the page's own pictures, links or text. */
  const hasFiles = (dt) => !!dt && [...(dt.items || [])].some((x) => x.kind === 'file');
  const count = (dt) => { const f = [...(dt.items || [])].filter((x) => x.kind === 'file'); return f.filter((x) => /^image\//.test(x.type)).length || f.length || 1; };
  /** A picture dragged from a website often arrives as an address, not a file. */
  const isWebPicture = (dt) => !hasFiles(dt) && /<img\b/i.test(dt.getData('text/html') || '');
  const NOT_A_FILE = 'That picture is still on its website. Save it to your computer first, then drop it here. Only use photos you’re allowed to.';

  /**
   * Paste a copied photo or screenshot. Text pastes as always: a box being typed in keeps its own paste unless the
   * clipboard holds nothing but a picture.
   */
  function paste(e, spot) {
    const dt = e.clipboardData, files = dt ? [...dt.files].filter((f) => /^image\//.test(f.type)) : [];
    const typing = e.target.closest && e.target.closest('input,textarea,[contenteditable=true]');
    if (!files.length || (typing && dt.getData('text/plain'))) return false;
    e.preventDefault();
    put(resolve(spot, files.length), files);
    return true;
  }

  S.drops = { resolve, over, put, paste, hasFiles, count, isWebPicture, NOT_A_FILE };
})();
