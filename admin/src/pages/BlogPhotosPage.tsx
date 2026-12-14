import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Pencil, Plus, RefreshCw, RotateCcw, Save, Trash2, Upload, X } from 'lucide-react';
import { apiRequest, getCachedApiResponse } from '../lib/api';
import { prepareImageUpload } from '../lib/imageUpload';
import { AdminModal } from '../components/AdminModal';
import { PRINT_GUIDES, type GuideCategory, type PrintGuide } from '../../../src/data/guides';
import { ALL_SERVICES } from '../../../src/data/services';

type BlogPhoto = {
  id: string;
  imageUrl: string;
  caption: string;
  altText: string;
  published: boolean;
  createdAt: string;
  updatedAt: string;
};

type BlogPhotosPayload = { photos: BlogPhoto[] };
type BlogPostOverride = {
  postId: string;
  title: string | null;
  category: string | null;
  readTime: string | null;
  summary: string | null;
  imageUrl: string | null;
  photoAlt: string | null;
  photoCaption: string | null;
  imageHidden: boolean;
  isCustom: boolean;
  serviceId: string | null;
  points: string[];
  deleted: boolean;
  updatedAt: string;
};
type BlogPostsPayload = { overrides: BlogPostOverride[] };
type BlogPostCard = PrintGuide & { deleted: boolean; hasImageOverride: boolean; imageHidden: boolean; isCustom: boolean };
type BlogPostDraft = Pick<PrintGuide, 'title' | 'category' | 'readTime' | 'summary' | 'photoAlt' | 'photoCaption' | 'serviceId'> & { pointsText: string; isCustom: boolean };

const fieldClass = 'mt-1.5 min-h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3.5 py-2.5 text-sm text-[#151515] placeholder:text-[#98A5AA] focus:border-[#0799bf] focus:outline-none focus:ring-2 focus:ring-[#0799bf]/15';

export function BlogPhotosPage() {
  const cached = getCachedApiResponse<BlogPhotosPayload>('/api/admin/blog-photos');
  const cachedPosts = getCachedApiResponse<BlogPostsPayload>('/api/admin/blog-posts');
  const [photos, setPhotos] = useState<BlogPhoto[]>(cached?.photos ?? []);
  const [postOverrides, setPostOverrides] = useState<BlogPostOverride[]>(cachedPosts?.overrides ?? []);
  const [postsLoading, setPostsLoading] = useState(!cachedPosts);
  const [postsError, setPostsError] = useState('');
  const [editingPostId, setEditingPostId] = useState('');
  const [postDraft, setPostDraft] = useState<BlogPostDraft | null>(null);
  const [postImageDataUrl, setPostImageDataUrl] = useState('');
  const [resetPostImage, setResetPostImage] = useState(false);
  const [hidePostImage, setHidePostImage] = useState(false);
  const [preparingPostImage, setPreparingPostImage] = useState(false);
  const [savingPostId, setSavingPostId] = useState('');
  const [confirmDeletePostId, setConfirmDeletePostId] = useState('');
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [updatingPhotoId, setUpdatingPhotoId] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState('');

  const overrideById = new Map(postOverrides.map((override) => [override.postId, override]));
  const blogPosts: BlogPostCard[] = PRINT_GUIDES.map((guide) => {
    const override = overrideById.get(guide.id);
    return {
      ...guide,
      title: override?.title ?? guide.title,
      category: (override?.category as GuideCategory | null) ?? guide.category,
      readTime: override?.readTime ?? guide.readTime,
      summary: override?.summary ?? guide.summary,
      photoSrc: override?.imageHidden ? undefined : override?.imageUrl ?? guide.photoSrc,
      photoAlt: override?.photoAlt ?? guide.photoAlt,
      photoCaption: override?.photoCaption ?? undefined,
      deleted: override?.deleted ?? false,
      hasImageOverride: Boolean(override?.imageUrl),
      imageHidden: override?.imageHidden ?? false,
      isCustom: false,
    };
  });
  const customBlogPosts: BlogPostCard[] = postOverrides.filter((override) => override.isCustom && override.title && override.category && override.serviceId).map((override) => ({
    id: override.postId,
    title: override.title!,
    category: override.category as GuideCategory,
    readTime: override.readTime ?? '3 minutes',
    summary: override.summary ?? '',
    serviceId: override.serviceId!,
    photoSrc: override.imageHidden ? undefined : override.imageUrl ?? undefined,
    photoAlt: override.photoAlt ?? '',
    photoCaption: override.photoCaption ?? undefined,
    points: override.points ?? [],
    deleted: override.deleted,
    hasImageOverride: Boolean(override.imageUrl),
    imageHidden: override.imageHidden,
    isCustom: true,
  }));
  const allBlogPosts = [
    ...blogPosts.filter((post) => !overrideById.get(post.id)?.isCustom),
    ...customBlogPosts,
    ...(editingPostId === '__new__' && postDraft ? [{
      id: '__new__',
      title: postDraft.title || 'New blog post',
      category: postDraft.category,
      readTime: postDraft.readTime,
      summary: postDraft.summary,
      serviceId: postDraft.serviceId,
      photoSrc: postImageDataUrl || undefined,
      photoAlt: postDraft.photoAlt,
      photoCaption: postDraft.photoCaption,
      points: postDraft.pointsText.split('\n').map((line) => line.trim()).filter(Boolean),
      deleted: false,
      hasImageOverride: false,
      imageHidden: false,
      isCustom: true,
    }] : []),
  ];
  const visibleBlogPosts = allBlogPosts.filter((post) => !post.deleted);
  const removedBlogPosts = allBlogPosts.filter((post) => post.deleted);

  const loadPosts = useCallback(async () => {
    setPostsLoading(true);
    try {
      const payload = await apiRequest<BlogPostsPayload>('/api/admin/blog-posts');
      setPostOverrides(payload.overrides);
      setPostsError('');
    } catch (err) {
      setPostsError(err instanceof Error ? err.message : 'Could not load built-in Blog posts. Please retry.');
    } finally {
      setPostsLoading(false);
    }
  }, []);

  const loadPhotos = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await apiRequest<BlogPhotosPayload>('/api/admin/blog-photos');
      setPhotos(payload.photos);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Blog photos. Please retry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadPhotos(); }, [loadPhotos]);
  useEffect(() => { void loadPosts(); }, [loadPosts]);

  useEffect(() => {
    if (!editingPostId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelEditingPost();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingPostId]);

  function startEditingPost(post: BlogPostCard) {
    setEditingPostId(post.id);
    setPostDraft({ title: post.title, category: post.category, readTime: post.readTime, summary: post.summary, photoAlt: post.photoAlt ?? '', photoCaption: post.photoCaption ?? '', serviceId: post.serviceId, pointsText: post.points.join('\n'), isCustom: post.isCustom });
    setPostImageDataUrl('');
    setResetPostImage(false);
    setHidePostImage(post.imageHidden);
    setPostsError('');
    setNotice('');
  }

  function startCreatingPost() {
    setEditingPostId('__new__');
    setPostDraft({ title: '', category: 'Design', readTime: '3 minutes', summary: '', photoAlt: '', photoCaption: '', serviceId: ALL_SERVICES[0]?.id ?? 'document-printing', pointsText: '', isCustom: true });
    setPostImageDataUrl('');
    setResetPostImage(false);
    setHidePostImage(false);
    setPostsError('');
    setNotice('');
  }

  function cancelEditingPost() {
    setEditingPostId('');
    setPostDraft(null);
    setPostImageDataUrl('');
    setResetPostImage(false);
    setHidePostImage(false);
  }

  async function selectPostImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setPreparingPostImage(true);
    setPostsError('');
    try {
      setPostImageDataUrl(await prepareImageUpload(file));
      setResetPostImage(false);
      setHidePostImage(false);
    } catch (err) {
      setPostsError(err instanceof Error ? err.message : 'Unable to prepare this image. Choose another image and try again.');
    } finally {
      setPreparingPostImage(false);
    }
  }

  async function saveBlogPost(event: FormEvent) {
    event.preventDefault();
    if (!postDraft || !editingPostId || savingPostId || preparingPostImage) return;
    setSavingPostId(editingPostId);
    setPostsError('');
    setNotice('');
    try {
      const body = {
        title: postDraft.title.trim(),
        category: postDraft.category,
        readTime: postDraft.readTime.trim(),
        summary: postDraft.summary.trim(),
        photoAlt: postDraft.photoAlt?.trim() ?? '',
        photoCaption: postDraft.photoCaption?.trim() ?? '',
        ...(postDraft.isCustom ? { serviceId: postDraft.serviceId, points: postDraft.pointsText.split('\n').map((line) => line.trim()).filter(Boolean) } : {}),
        ...(postOverrides.find((item) => item.postId === editingPostId)?.imageHidden && !hidePostImage ? { imageHidden: false } : {}),
        ...(hidePostImage ? { imageHidden: true, resetImage: true } : {}),
        ...(postImageDataUrl ? { imageDataUrl: postImageDataUrl } : {}),
        ...(resetPostImage ? { resetImage: true, imageHidden: false } : {}),
      };
      const isCreating = editingPostId === '__new__';
      const payload = isCreating
        ? await apiRequest<{ override: BlogPostOverride }>('/api/admin/blog-posts', { method: 'POST', body })
        : await apiRequest<{ override: BlogPostOverride }>(`/api/admin/blog-posts/${encodeURIComponent(editingPostId)}`, { method: 'PATCH', body });
      setPostOverrides((current) => [...current.filter((item) => item.postId !== payload.override.postId), payload.override]);
      cancelEditingPost();
      setNotice(isCreating ? 'Blog post created and published on the customer Blog page.' : 'Blog post updated. Changes are now visible on the customer Blog page.');
    } catch (err) {
      setPostsError(err instanceof Error ? err.message : 'Could not save this Blog post. Please retry.');
    } finally {
      setSavingPostId('');
    }
  }

  async function setBlogPostDeleted(postId: string, deleted: boolean) {
    setSavingPostId(postId);
    setPostsError('');
    setNotice('');
    try {
      const payload = await apiRequest<{ override: BlogPostOverride }>(`/api/admin/blog-posts/${encodeURIComponent(postId)}`, { method: 'PATCH', body: { deleted } });
      setPostOverrides((current) => [...current.filter((item) => item.postId !== payload.override.postId), payload.override]);
      setConfirmDeletePostId('');
      if (editingPostId === postId) cancelEditingPost();
      setNotice(deleted ? 'Blog post removed from the customer Blog page.' : 'Blog post restored on the customer Blog page.');
    } catch (err) {
      setPostsError(err instanceof Error ? err.message : 'Could not update this Blog post. Please retry.');
    } finally {
      setSavingPostId('');
    }
  }

  async function togglePublished(photo: BlogPhoto) {
    setUpdatingPhotoId(photo.id);
    setError('');
    setNotice('');
    try {
      const payload = await apiRequest<{ photo: BlogPhoto }>(`/api/admin/blog-photos/${encodeURIComponent(photo.id)}`, {
        method: 'PATCH',
        body: { published: !photo.published },
      });
      setPhotos((current) => current.map((item) => item.id === photo.id ? payload.photo : item));
      setNotice(payload.photo.published ? 'Photo published on the Blog page.' : 'Photo unpublished from the Blog page.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this photo. Please retry.');
    } finally {
      setUpdatingPhotoId('');
    }
  }

  async function removePhoto(photo: BlogPhoto) {
    setUpdatingPhotoId(photo.id);
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/admin/blog-photos/${encodeURIComponent(photo.id)}`, { method: 'DELETE' });
      setPhotos((current) => current.filter((item) => item.id !== photo.id));
      setConfirmRemoveId('');
      setNotice('Photo removed from the Blog page.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove this photo. Please retry.');
    } finally {
      setUpdatingPhotoId('');
    }
  }

  return (
    <main className="w-full space-y-6 pb-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm leading-6 text-[#667982]">Create and update the images and content shown on the customer Blog page.</p>
        <button type="button" onClick={() => { void loadPhotos(); void loadPosts(); }} disabled={loading || postsLoading} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-[#DCE8ED] bg-white px-4 py-2 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-60">
          <RefreshCw className={`h-4 w-4 ${loading || postsLoading ? 'animate-spin' : ''}`} aria-hidden="true" /> Refresh
        </button>
      </header>

      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-3 text-sm text-[#A63A27]">{error}<button type="button" onClick={() => void loadPhotos()} className="min-h-9 rounded-lg bg-white px-3 font-semibold">Retry</button></div>}
      {notice && <div role="status" className="rounded-2xl border border-[#CBE2D1] bg-[#EFF7F0] px-4 py-3 text-sm text-[#286047]">{notice}</div>}

      <section aria-labelledby="blog-post-images-heading" className="space-y-4">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="mt-1 text-sm leading-5 text-[#667982]">Edit post details, preview or replace its image, add a caption, or remove the image. Changes appear on the customer Blog after saving.</p>
            </div>
            <button type="button" onClick={startCreatingPost} disabled={Boolean(editingPostId) || (postsLoading && !cachedPosts)} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-[#087fa1] px-4 text-sm font-semibold text-white hover:bg-[#076d89] disabled:opacity-60"><Plus className="h-4 w-4" aria-hidden="true" />Create blog post</button>
          </div>
        </div>
        {postsError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-3 text-sm text-[#A63A27]">{postsError}<button type="button" onClick={() => void loadPosts()} className="min-h-9 rounded-lg bg-white px-3 font-semibold">Retry</button></div>}
        {postsLoading && !cachedPosts ? <p className="rounded-2xl border border-[#DCE8ED] bg-white px-4 py-8 text-center text-sm text-[#667982]">Loading Blog posts…</p> : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {visibleBlogPosts.map((post) => {
              const isEditing = editingPostId === post.id;
              const baseImage = post.isCustom ? undefined : PRINT_GUIDES.find((guide) => guide.id === post.id)?.photoSrc;
              const previewImage = isEditing && hidePostImage ? undefined : isEditing && resetPostImage ? baseImage : isEditing && postImageDataUrl ? postImageDataUrl : isEditing && post.imageHidden ? baseImage : post.photoSrc;
              const card = (
                <article key={post.id} className="overflow-hidden rounded-[20px] border border-[#DCE8ED] bg-white shadow-[0_4px_18px_rgba(75,56,35,0.04)]">
                  <div className={`${post.id === '__new__' ? 'w-full aspect-[16/7] max-h-56' : 'aspect-[4/3]'} overflow-hidden bg-[#F8FBFC]`}>
                    {previewImage ? <img src={previewImage} alt={isEditing ? postDraft?.photoAlt ?? '' : post.photoAlt ?? ''} loading="lazy" decoding="async" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-sm text-[#829198]">No image</div>}
                  </div>
                  <div className="space-y-3 p-4">
                    {!isEditing || !postDraft ? (
                      <>
                        <div className="flex items-center gap-3 text-xs text-[#667982]">
                          <span className="rounded-md border border-[#DCE8ED] bg-[#F8FBFC] px-2.5 py-1 font-medium">{post.category}</span>
                        </div>
                        <h3 className="text-sm font-semibold leading-5 text-[#151515]">{post.title}</h3>
                        <p className="line-clamp-2 text-xs leading-5 text-[#667982]">{post.summary}</p>
                        {confirmDeletePostId === post.id ? (
                          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[#FFF5F2] p-3">
                            <span className="mr-auto text-xs font-medium text-[#8E392B]">Remove this post from the customer Blog?</span>
                            <button type="button" onClick={() => setConfirmDeletePostId('')} className="min-h-9 rounded-lg px-2.5 text-xs font-semibold text-[#536F79]">Keep post</button>
                            <button type="button" disabled={savingPostId === post.id} onClick={() => void setBlogPostDeleted(post.id, true)} className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[#A43A2B] px-2.5 text-xs font-semibold text-white disabled:opacity-60"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{savingPostId === post.id ? 'Removing…' : 'Remove post'}</button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2 border-t border-[#EDF2F4] pt-3">
                            <button type="button" onClick={() => startEditingPost(post)} className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#BFEAF4] bg-[#F0FBFD] px-3 text-xs font-semibold text-[#087fa1] hover:bg-[#E4F8FC]"><Pencil className="h-3.5 w-3.5" aria-hidden="true" />Edit post</button>
                            <button type="button" onClick={() => setConfirmDeletePostId(post.id)} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[#F1D0C7] px-3 text-xs font-semibold text-[#A43A2B] hover:bg-[#FFF2EF]"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Delete</button>
                          </div>
                        )}
                      </>
                    ) : (
                      <form onSubmit={(event) => void saveBlogPost(event)} className="space-y-3">
                        <div className="flex flex-wrap gap-2">
                          <label className={`inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#BFEAF4] bg-[#F0FBFD] px-3 text-xs font-semibold text-[#087fa1] hover:bg-[#E4F8FC] ${preparingPostImage ? 'pointer-events-none opacity-60' : ''}`}>
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />{preparingPostImage ? 'Preparing…' : postImageDataUrl ? 'Replace selected image' : previewImage ? 'Replace image' : 'Upload image'}
                            <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={preparingPostImage || Boolean(savingPostId)} onChange={(event) => void selectPostImage(event)} />
                          </label>
                          {post.hasImageOverride && !postImageDataUrl && !resetPostImage && <button type="button" onClick={() => { setResetPostImage(true); setHidePostImage(false); setPostImageDataUrl(''); }} className="inline-flex min-h-10 items-center justify-center gap-1 rounded-xl border border-[#DCE8ED] px-3 text-xs font-semibold text-[#536F79]"><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Use original</button>}
                          {previewImage && <button type="button" onClick={() => { setHidePostImage(true); setResetPostImage(false); setPostImageDataUrl(''); }} className="inline-flex min-h-10 items-center justify-center gap-1 rounded-xl border border-[#F1D0C7] px-3 text-xs font-semibold text-[#A43A2B]"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Remove image</button>}
                          {hidePostImage && (post.photoSrc || baseImage) && <button type="button" onClick={() => { setHidePostImage(false); setResetPostImage(false); }} className="min-h-10 rounded-xl border border-[#DCE8ED] px-3 text-xs font-semibold text-[#536F79]">Keep image</button>}
                          {postImageDataUrl && <button type="button" onClick={() => setPostImageDataUrl('')} className="min-h-10 rounded-xl border border-[#DCE8ED] px-3 text-xs font-semibold text-[#536F79]">Clear selection</button>}
                          {resetPostImage && <button type="button" onClick={() => setResetPostImage(false)} className="min-h-10 rounded-xl border border-[#DCE8ED] px-3 text-xs font-semibold text-[#536F79]">Keep current</button>}
                        </div>
                        <p className="text-[11px] leading-4 text-[#829198]">JPG, PNG, or WebP · up to 8 MB. Image is optimized before saving.</p>
                        <label className="block text-xs font-semibold text-[#536F79]">Post title
                          <input required maxLength={120} value={postDraft.title} onChange={(event) => setPostDraft((current) => current ? { ...current, title: event.target.value } : current)} className={fieldClass} />
                        </label>
                        <label className="block text-xs font-semibold text-[#536F79]">Category
                          <select value={postDraft.category} onChange={(event) => setPostDraft((current) => current ? { ...current, category: event.target.value as GuideCategory } : current)} className={fieldClass}>
                            <option value="Design">Design</option><option value="Printing">Printing</option><option value="Keepsakes">Keepsakes</option>
                          </select>
                        </label>
                        {post.isCustom && <label className="block text-xs font-semibold text-[#536F79]">Related service
                          <select required value={postDraft.serviceId} onChange={(event) => setPostDraft((current) => current ? { ...current, serviceId: event.target.value } : current)} className={fieldClass}>
                            {ALL_SERVICES.map((service) => <option key={service.id} value={service.id}>{service.serviceName}</option>)}
                          </select>
                        </label>}
                        <label className="block text-xs font-semibold text-[#536F79]">Post summary
                          <textarea maxLength={500} rows={3} value={postDraft.summary} onChange={(event) => setPostDraft((current) => current ? { ...current, summary: event.target.value } : current)} className={fieldClass} />
                        </label>
                        {post.isCustom && <label className="block text-xs font-semibold text-[#536F79]">Article details <span className="font-normal text-[#829198]">(one item per line)</span>
                          <textarea required maxLength={5000} rows={4} value={postDraft.pointsText} onChange={(event) => setPostDraft((current) => current ? { ...current, pointsText: event.target.value } : current)} className={fieldClass} placeholder="Write a useful detail for readers on each line" />
                        </label>}
                        <label className="block text-xs font-semibold text-[#536F79]">Image caption <span className="font-normal text-[#829198]">(optional)</span>
                          <input maxLength={200} value={postDraft.photoCaption ?? ''} onChange={(event) => setPostDraft((current) => current ? { ...current, photoCaption: event.target.value } : current)} className={fieldClass} placeholder="A short caption for customers" />
                        </label>
                        <label className="block text-xs font-semibold text-[#536F79]">Image alt text
                          <input maxLength={300} value={postDraft.photoAlt ?? ''} onChange={(event) => setPostDraft((current) => current ? { ...current, photoAlt: event.target.value } : current)} className={fieldClass} placeholder="Describe the image" />
                        </label>
                        <div className="flex flex-wrap gap-2 border-t border-[#EDF2F4] pt-3">
                          <button type="submit" disabled={savingPostId === post.id || preparingPostImage} className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#087fa1] px-3 text-xs font-semibold text-white hover:bg-[#076d89] disabled:opacity-60"><Save className="h-3.5 w-3.5" aria-hidden="true" />{savingPostId === post.id ? 'Saving…' : post.isCustom ? post.id === '__new__' ? 'Publish post' : 'Save changes' : 'Save changes'}</button>
                          <button type="button" onClick={cancelEditingPost} disabled={savingPostId === post.id} className="min-h-10 rounded-xl border border-[#DCE8ED] px-3 text-xs font-semibold text-[#536F79]">Cancel</button>
                        </div>
                      </form>
                    )}
                  </div>
                </article>
              );
              if (post.id !== '__new__' && !isEditing) return card;
              return (
                <AdminModal
                  key={`${post.id}-blog-post-modal`}
                  ariaLabelledBy="blog-post-editor-title"
                  onBackdropClick={cancelEditingPost}
                >
                  <div className="w-full max-w-2xl overflow-hidden rounded-[22px] border border-[#DCE8ED] bg-white shadow-[0_24px_80px_rgba(10,30,40,0.25)]">
                    <header className="flex items-center justify-between gap-4 border-b border-[#E7EEF1] px-5 py-4 sm:px-6">
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#087fa1]">Blog Post Images</p>
                        <h2 id="blog-post-editor-title" className="mt-1 text-lg font-bold text-[#151515]">{post.id === '__new__' ? 'Create blog post' : 'Edit blog post'}</h2>
                      </div>
                      <button type="button" onClick={cancelEditingPost} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#DCE8ED] text-[#536F79] hover:bg-[#F5FAFC]" aria-label={post.id === '__new__' ? 'Close create blog post' : 'Close edit blog post'}>
                        <X className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </header>
                    <div className="max-h-[calc(100dvh-7rem)] overflow-y-auto p-4 sm:p-5">
                      {postsError && <div role="alert" className="mb-3 rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-3 py-2 text-sm text-[#A63A27]">{postsError}</div>}
                      {card}
                    </div>
                  </div>
                </AdminModal>
              );
            })}
          </div>
        )}
        {removedBlogPosts.length > 0 && (
          <div className="space-y-3 border-t border-[#E7EEF1] pt-4">
            <div><h3 className="text-sm font-bold text-[#536F79]">Removed posts</h3><p className="mt-1 text-xs text-[#829198]">These posts are hidden from customers. Restore one to show it again.</p></div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {removedBlogPosts.map((post) => (
                <article key={post.id} className="flex items-center gap-3 rounded-2xl border border-dashed border-[#DCE8ED] bg-white p-3">
                  {post.photoSrc ? <img src={post.photoSrc} alt="" className="h-16 w-20 shrink-0 rounded-xl object-cover" /> : <div className="flex h-16 w-20 shrink-0 items-center justify-center rounded-xl bg-[#F2F8FA] text-[10px] text-[#829198]">No image</div>}
                  <div className="min-w-0 flex-1"><p className="line-clamp-2 text-xs font-semibold text-[#536F79]">{post.title}</p><span className="mt-1 inline-block rounded-full bg-[#F5F1EA] px-2 py-0.5 text-[10px] font-semibold text-[#796E63]">Removed</span></div>
                  <button type="button" disabled={savingPostId === post.id} onClick={() => void setBlogPostDeleted(post.id, false)} className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-[#BFEAF4] bg-[#F0FBFD] px-2.5 text-[11px] font-semibold text-[#087fa1] disabled:opacity-60"><RotateCcw className="h-3 w-3" aria-hidden="true" />Restore</button>
                </article>
              ))}
            </div>
          </div>
        )}
      </section>

      <section aria-labelledby="published-photos-heading" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
          <h2 id="published-photos-heading" className="text-lg font-bold text-[#151515]">Existing studio gallery</h2>
            <p className="mt-1 text-sm text-[#667982]">Previously published studio photos stay here. You can hide or remove them without affecting blog post images.</p>
          </div>
          {!loading && <span className="text-sm text-[#667982]">{photos.length} {photos.length === 1 ? 'photo' : 'photos'}</span>}
        </div>
        {loading && photos.length === 0 ? <p className="rounded-2xl border border-[#DCE8ED] bg-white px-4 py-8 text-center text-sm text-[#667982]">Loading photos…</p> : photos.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-[#C8D9DF] bg-white px-4 py-8 text-center text-sm text-[#667982]">No photos have been published yet.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {photos.map((photo) => (
              <article key={photo.id} className="overflow-hidden rounded-[20px] border border-[#DCE8ED] bg-white shadow-[0_4px_18px_rgba(75,56,35,0.04)]">
                <div className="aspect-[4/3] overflow-hidden bg-[#F8FBFC]"><img src={photo.imageUrl} alt={photo.altText || ''} loading="lazy" className="h-full w-full object-cover" /></div>
                <div className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-[#151515]">{photo.caption || 'No caption'}</p>
                      <p className="mt-1 break-words text-xs leading-5 text-[#667982]">Alt text: {photo.altText || 'Not set'}</p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${photo.published ? 'bg-[#E7F2E8] text-[#286047]' : 'bg-[#F5F1EA] text-[#796E63]'}`}>{photo.published ? 'Published' : 'Hidden'}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 border-t border-[#EDF2F4] pt-3">
                    <button type="button" disabled={updatingPhotoId === photo.id} onClick={() => void togglePublished(photo)} className="min-h-10 flex-1 rounded-xl border border-[#BFEAF4] bg-[#F0FBFD] px-3 text-xs font-semibold text-[#087fa1] hover:bg-[#E4F8FC] disabled:opacity-60">
                      {updatingPhotoId === photo.id ? 'Saving…' : photo.published ? 'Unpublish' : 'Publish'}
                    </button>
                    {confirmRemoveId === photo.id ? (
                      <div className="flex min-h-10 w-full items-center justify-end gap-2 rounded-xl bg-[#FFF5F2] px-2">
                        <span className="mr-auto text-xs font-medium text-[#8E392B]">Remove permanently?</span>
                        <button type="button" onClick={() => setConfirmRemoveId('')} className="min-h-9 rounded-lg px-2.5 text-xs font-semibold text-[#536F79]">Keep</button>
                        <button type="button" disabled={updatingPhotoId === photo.id} onClick={() => void removePhoto(photo)} className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[#A43A2B] px-2.5 text-xs font-semibold text-white disabled:opacity-60"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                      </div>
                    ) : (
                      <button type="button" disabled={updatingPhotoId === photo.id} onClick={() => setConfirmRemoveId(photo.id)} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[#F1D0C7] px-3 text-xs font-semibold text-[#A43A2B] hover:bg-[#FFF2EF] disabled:opacity-60"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
