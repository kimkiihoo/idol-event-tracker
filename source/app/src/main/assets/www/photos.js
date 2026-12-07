(function (root) {
  'use strict';

  const VIDEO_EXTENSION_PATTERN = /\.(?:mp4|webm|mov|mkv|3gp|m4v)(?:$|\?)/i;
  const VIDEO_DATA_URL_PATTERN = /^data:video\//i;
  const VALID_IMAGE_PATTERN = /^(?:data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}|https:\/\/idol\.local\/photos\/[0-9a-f]{64}\.(jpg|png|webp))$/;
  const VALID_VIDEO_DATA_PATTERN = /^data:video\/(?:mp4|webm|quicktime|x-matroska|3gpp);base64,[A-Za-z0-9+/]+={0,2}$/;
  const VALID_VIDEO_LOCAL_PATTERN = /^https:\/\/idol\.local\/photos\/[0-9a-f]{64}\.(?:mp4|webm|mov|mkv|3gp|m4v)$/;
  const ALBUM_CATEGORY_LABELS = { all: '全部', event: '演出', cheki: '拍立得', phone: '手机合影', other: '其它' };
  const ALBUM_MEDIA_LABELS = { all: '全部媒体', image: '仅照片', video: '仅视频' };

  const photoPickerCallbacks = new Map();
  const albumViewState = { category: 'all', mediaType: 'all', year: '', query: '', limit: 30 };
  let activeLightboxKeyHandler = null;

  function isVideo(photoOrSrc) {
    if (!photoOrSrc) return false;
    if (typeof photoOrSrc === 'object') {
      if (photoOrSrc.media_type === 'video') return true;
      if (photoOrSrc.media_type === 'image') return false;
      photoOrSrc = photoOrSrc.data;
    }
    return typeof photoOrSrc === 'string' && (VIDEO_EXTENSION_PATTERN.test(photoOrSrc) || VIDEO_DATA_URL_PATTERN.test(photoOrSrc));
  }

  function hasNativeVideoPlayer() {
    return !!(root.AndroidBridge && typeof root.AndroidBridge.playVideo === 'function');
  }

  function videoPosterUrl(src) {
    if (typeof src === 'string' && root.AndroidBridge && src.startsWith('https://idol.local/photos/')) {
      return 'https://idol.local/thumbs/' + src.slice('https://idol.local/photos/'.length) + '.jpg';
    }
    return '';
  }

  function renderVideoElement(ctx, id, src, options) {
    const opts = options || {};
    const poster = videoPosterUrl(src);
    return '<video id="' + id + '" class="' + (opts.className || 'photo-preview') + '" controls playsinline preload="' +
      (opts.preload || 'metadata') + '"' + (opts.autoplay ? ' autoplay' : '') +
      (poster ? ' poster="' + ctx.esc(poster) + '"' : '') +
      ' src="' + ctx.esc(src) + '"></video>';
  }

  function pauseVideos(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    const videos = container.querySelectorAll('video');
    if (!videos || !videos.length) return;
    Array.from(videos).forEach(video => {
      if (video && typeof video.pause === 'function') {
        try { video.pause(); } catch (_) {}
      }
    });
  }

  function releaseVideos(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    const videos = container.querySelectorAll('video');
    if (!videos || !videos.length) return;
    Array.from(videos).forEach(video => {
      if (!video) return;
      if (typeof video.pause === 'function') { try { video.pause(); } catch (_) {} }
      if (typeof video.removeAttribute === 'function') { try { video.removeAttribute('src'); } catch (_) {} }
      if (typeof video.load === 'function') { try { video.load(); } catch (_) {} }
    });
  }

  function launchNativeVideo(src, title) {
    pauseVideos(typeof document !== 'undefined' ? document : null);
    if (hasNativeVideoPlayer()) {
      root.AndroidBridge.playVideo(src, title || '');
    }
  }

  // 当 WebView 内置解码器在低端机型或特殊编码视频上卡顿/黑屏时，自动提示切换原生播放器
  function bindNativeVideoFallback(selector, src, title) {
    const el = document.querySelector(selector);
    if (!el || typeof el.addEventListener !== 'function') return;
    let watchTimer = null;
    let hintEl = null;
    let waitStartTime = 0;

    const clearWatch = () => {
      if (watchTimer) {
        clearTimeout(watchTimer);
        watchTimer = null;
      }
    };

    const showHint = message => {
      if (hintEl || !el.parentNode || typeof document.createElement !== 'function') return;
      hintEl = document.createElement('div');
      hintEl.className = 'video-fallback-hint';
      const msgSpan = document.createElement('span');
      msgSpan.textContent = message;
      hintEl.appendChild(msgSpan);
      if (hasNativeVideoPlayer()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'outline compact';
        btn.textContent = '原生播放';
        btn.addEventListener('click', () => launchNativeVideo(src, title));
        hintEl.appendChild(btn);
      }
      if (el.nextSibling) el.parentNode.insertBefore(hintEl, el.nextSibling);
      else el.parentNode.appendChild(hintEl);
    };

    const armWatch = () => {
      clearWatch();
      waitStartTime = Number(el.currentTime) || 0;
      watchTimer = setTimeout(() => {
        watchTimer = null;
        if (el.isConnected === false) return;
        if (!el.paused && !el.ended && el.readyState < 3 && (Number(el.currentTime) || 0) <= waitStartTime + 0.05) {
          showHint('视频加载较慢，可切换原生播放器');
        }
      }, 4000);
    };

    el.addEventListener('play', armWatch);
    el.addEventListener('waiting', armWatch);
    el.addEventListener('stalled', armWatch);
    el.addEventListener('loadeddata', () => {
      if (el.videoWidth === 0) showHint('当前画面暂无法解码，请点击原生播放');
    });
    el.addEventListener('playing', () => {
      if (el.videoWidth === 0) showHint('当前画面暂无法解码，请点击原生播放');
      else clearWatch();
    });
    el.addEventListener('timeupdate', () => {
      if ((Number(el.currentTime) || 0) > waitStartTime + 0.05) clearWatch();
    });
    el.addEventListener('pause', clearWatch);
    el.addEventListener('ended', clearWatch);
    el.addEventListener('emptied', clearWatch);
    el.addEventListener('error', () => {
      clearWatch();
      if (hintEl && hintEl.parentNode) {
        hintEl.parentNode.removeChild(hintEl);
        hintEl = null;
      }
      if (!hasNativeVideoPlayer()) return;
      const poster = videoPosterUrl(src);
      const wrap = document.createElement('button');
      wrap.type = 'button';
      wrap.className = 'outline';
      wrap.style.width = '100%';
      wrap.style.margin = '12px 0';
      wrap.innerHTML = (poster ? '<img class="photo-preview" src="' + poster.replace(/"/g, '&quot;') + '" alt="视频封面">' : '') +
        '<span>该编码需使用原生引擎播放 · 点击播放 ▶</span>';
      wrap.addEventListener('click', () => launchNativeVideo(src, title));
      if (el.parentNode) el.parentNode.replaceChild(wrap, el);
    });
  }

  function renderMediaThumbnail(ctx, photo, altText) {
    if (isVideo(photo)) {
      const poster = videoPosterUrl(photo.data);
      const inner = poster
        ? '<img class="media-thumb" loading="lazy" src="' + ctx.esc(poster) + '" alt="' + ctx.esc(photo.caption || '记录视频') + '">'
        : '<video class="media-thumb" muted playsinline preload="metadata" src="' + ctx.esc(photo.data) + '#t=0.1"></video>';
      return '<div class="video-thumb-wrap">' + inner + '<span class="video-badge">▶ 视频</span></div>';
    }
    return '<img loading="lazy" src="' + ctx.esc(photo.data) + '" alt="' + ctx.esc(photo.caption || altText || '记录照片') + '">';
  }

  function renderThumbnailGrid(ctx, photos, prefix, editable) {
    return '<div class="photo-grid">' +
      photos.map((photo, index) => {
        const video = isVideo(photo);
        const orderControls = editable && photos.length > 1
          ? '<div class="photo-order-bar">' +
            '<button type="button" class="outline compact" data-photo-move="' + index + ':-1"' + (index === 0 ? ' disabled' : '') + '>← 前移</button>' +
            '<button type="button" class="outline compact" data-photo-move="' + index + ':1"' + (index === photos.length - 1 ? ' disabled' : '') + '>后移 →</button>' +
            '</div>'
          : '';
        const footer = editable
          ? orderControls +
            ctx.field(video ? '视频说明' : '照片说明', prefix + '-caption-' + index, photo.caption || '', 'text', 'maxlength="500"') +
            '<button type="button" class="text danger" data-photo-remove="' + index + '">' + (video ? '删除视频' : '删除照片') + '</button>'
          : (photo.caption ? '<small>' + ctx.esc(photo.caption) + '</small>' : '');
        return '<div><button type="button" class="photo-thumb" data-photo-view="' + prefix + '-' + index + '">' +
          renderMediaThumbnail(ctx, photo, '记录照片') +
          '</button>' + footer + '</div>';
      }).join('') +
      '</div>';
  }

  function editor(ctx, host, initial, options) {
    const photos = ctx.C.clone(initial || []);
    let allowVideo = !!(options && options.allowVideo);
    let pending = false;
    const token = ctx.uid();
    document.getElementById(host).dataset.photoToken = token;

    function paint() {
      const hasVideo = allowVideo || photos.some(isVideo);
      const countText = hasVideo ? photos.length + ' 项' : photos.length + ' 张';
      const heading = hasVideo ? '照片 / 视频 · ' + countText : '照片 · ' + countText;
      const btnText = allowVideo ? '＋ 添加照片/视频' : '＋ 添加照片';
      const helpText = allowVideo
        ? '支持一次选择多张照片或常见格式视频（MP4 / MOV / WebM / MKV / 3GP），完整备份包含全部媒体。每条记录最多 20 项。'
        : '支持一次选择多张照片，选后压缩保存，完整备份包含照片。每条记录最多 20 张。';
      document.getElementById(host).innerHTML =
        '<div class="row"><h3>' + heading + '</h3><button type="button" id="' + host + '-add" class="outline compact">' + btnText + '</button></div>' +
        '<p class="subtle">' + helpText + '</p>' +
        renderThumbnailGrid(ctx, photos, host, true) +
        '<div id="' + host + '-preview"></div>';

      ctx.on('#' + host + '-add', 'click', pick);
      ctx.allOn('#' + host + ' [data-photo-move]', 'click', button => {
        const [idxText, deltaText] = String(button.dataset.photoMove || '').split(':');
        const idx = Number(idxText);
        const targetIdx = idx + Number(deltaText);
        if (targetIdx < 0 || targetIdx >= photos.length) return;
        const moved = photos.splice(idx, 1)[0];
        photos.splice(targetIdx, 0, moved);
        paint();
      });
      ctx.allOn('#' + host + ' [data-photo-remove]', 'click', button => {
        photos.splice(Number(button.dataset.photoRemove), 1);
        paint();
      });
      photos.forEach((photo, index) => {
        ctx.on('#' + host + '-caption-' + index, 'input', () => {
          photo.caption = ctx.read(host + '-caption-' + index);
        });
      });
      ctx.allOn('#' + host + ' [data-photo-view]', 'click', button => {
        const index = Number(button.dataset.photoView.slice(host.length + 1));
        const item = photos[index];
        if (!item) return;
        const previewHost = document.getElementById(host + '-preview');
        releaseVideos(previewHost);
        if (isVideo(item)) {
          previewHost.innerHTML = renderVideoElement(ctx, host + '-preview-video', item.data);
          bindNativeVideoFallback('#' + host + '-preview-video', item.data, item.caption || '视频预览');
        } else {
          previewHost.innerHTML = '<img class="photo-preview" src="' + ctx.esc(item.data) + '" alt="照片预览">';
        }
      });
    }

    function setPending(value) {
      pending = value;
      const hostElement = document.getElementById(host);
      if (!hostElement || hostElement.dataset.photoToken !== token) return;
      const button = document.getElementById(host + '-add');
      if (button) {
        button.disabled = value;
        button.textContent = value
          ? (allowVideo ? '正在处理媒体…' : '正在处理照片…')
          : (allowVideo ? '＋ 添加照片/视频' : '＋ 添加照片');
      }
    }

    function isValidMediaData(data) {
      if (typeof data !== 'string') return false;
      if (data.length <= 700000 && VALID_IMAGE_PATTERN.test(data)) return true;
      if (!allowVideo) return false;
      return (data.length <= 15000000 && VALID_VIDEO_DATA_PATTERN.test(data)) || VALID_VIDEO_LOCAL_PATTERN.test(data);
    }

    function receive(list) {
      setPending(false);
      const items = Array.isArray(list) ? list : (list == null ? [] : [list]);
      if (!items.length) return;
      const hostEl = document.getElementById(host);
      if (!hostEl || hostEl.dataset.photoToken !== token || document.querySelector('#modal').classList.contains('hidden')) return;
      let added = 0;
      let invalid = 0;
      let overflow = 0;
      for (const data of items) {
        if (data == null) continue;
        if (!isValidMediaData(data)) { invalid++; continue; }
        if (photos.length >= 20) { overflow++; continue; }
        photos.push(Object.assign({ id: ctx.uid(), data, caption: '' }, isVideo(data) ? { media_type: 'video' } : {}));
        added++;
      }
      if (added) paint();
      if (overflow) ctx.notify('每条记录最多保存 20 项媒体，超出部分已跳过');
      else if (invalid) ctx.notify(added ? '部分文件格式无效或过大已跳过' : (allowVideo ? '媒体格式无效或过大' : '照片格式无效或过大'));
    }

    async function compressImageFile(file) {
      if (file.size > 50 * 1024 * 1024) throw new Error('请选择 50 MB 以内的图片');
      const picture = await createImageBitmap(file);
      try {
        const scale = Math.min(1, 1280 / Math.max(picture.width, picture.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(picture.width * scale));
        canvas.height = Math.max(1, Math.round(picture.height * scale));
        const drawing = canvas.getContext('2d');
        drawing.fillStyle = '#ffffff';
        drawing.fillRect(0, 0, canvas.width, canvas.height);
        drawing.drawImage(picture, 0, 0, canvas.width, canvas.height);
        let quality = 0.85;
        let data;
        do {
          data = canvas.toDataURL('image/jpeg', quality);
          quality -= 0.1;
        } while (data.length > 700000 && quality >= 0.35);
        return data;
      } finally {
        picture.close();
      }
    }

    function readVideoDataUrl(file) {
      if (file.size > 10 * 1024 * 1024) throw new Error('网页预览模式单个视频请勿超过 10 MB');
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取视频失败'));
        reader.readAsDataURL(file);
      });
    }

    async function pick() {
      if (pending) throw new Error('请等待当前媒体处理完成');
      const remaining = 20 - photos.length;
      if (remaining <= 0) throw new Error(allowVideo ? '每条记录最多保存 20 项媒体' : '每条记录最多保存 20 张照片');
      setPending(true);
      photoPickerCallbacks.clear();
      photoPickerCallbacks.set(token, receive);
      if (root.AndroidBridge) {
        try {
          if (typeof root.AndroidBridge.pickMedia === 'function') root.AndroidBridge.pickMedia(token, remaining, allowVideo);
          else if (typeof root.AndroidBridge.pickPhotos === 'function') root.AndroidBridge.pickPhotos(token, remaining);
          else root.AndroidBridge.pickPhoto(token);
        } catch (error) {
          setPending(false);
          throw error;
        }
        return;
      }
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = allowVideo
        ? 'image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,video/x-matroska,video/3gpp,.mp4,.mov,.webm,.mkv,.3gp,.m4v'
        : 'image/jpeg,image/png,image/webp';
      input.multiple = true;
      input.oncancel = () => setPending(false);
      input.onchange = async () => {
        try {
          const files = Array.from(input.files || []);
          if (!files.length) return;
          const batch = [];
          let failed = 0;
          for (const file of files.slice(0, remaining)) {
            try {
              const isVid = (file.type && file.type.startsWith('video/')) || VIDEO_EXTENSION_PATTERN.test(file.name || '');
              if (isVid) {
                if (!allowVideo) { failed++; continue; }
                batch.push(await readVideoDataUrl(file));
              } else {
                batch.push(await compressImageFile(file));
              }
            } catch (_) {
              failed++;
            }
          }
          if (files.length > remaining) ctx.notify('最多还可添加 ' + remaining + ' 项，超出部分已跳过');
          if (batch.length) receive(batch);
          else if (failed) ctx.notify(allowVideo ? '读取照片或视频失败' : '读取照片失败');
        } catch (error) {
          ctx.notify(error.message || '读取媒体失败');
        } finally {
          setPending(false);
        }
      };
      input.click();
    }

    paint();
    return {
      peek: () => photos.slice(),
      get: () => {
        if (pending) throw new Error(allowVideo ? '媒体仍在处理，请稍后保存' : '照片仍在处理，请稍后保存');
        return ctx.C.clone(photos);
      },
      setAllowVideo: next => {
        const flag = !!next;
        if (flag !== allowVideo) {
          allowVideo = flag;
          paint();
        }
      },
    };
  }

  function gallery(ctx, photos, prefix) {
    if (!photos || !photos.length) return '';
    const hasVideo = photos.some(isVideo);
    return '<h3>' + (hasVideo ? '照片 / 视频 · ' + photos.length + ' 项' : '照片 · ' + photos.length + ' 张') + '</h3>' +
      renderThumbnailGrid(ctx, photos, prefix, false);
  }

  function savePhoto(ctx, src) {
    if (!src) return;
    if (root.AndroidBridge && typeof root.AndroidBridge.savePhotoToGallery === 'function') {
      root.AndroidBridge.savePhotoToGallery(src);
      return;
    }
    if (typeof document.createElement === 'function') {
      const video = isVideo(src);
      const link = document.createElement('a');
      link.href = src;
      link.download = 'idol-recorder-' + Date.now() + (video ? '.mp4' : '.jpg');
      link.click();
      if (ctx && ctx.notify) ctx.notify(video ? '已开始下载视频' : '已开始下载照片');
    }
  }

  function clearLightboxKeyListener() {
    if (activeLightboxKeyHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', activeLightboxKeyHandler);
    }
    activeLightboxKeyHandler = null;
  }

  function closeLightbox() {
    clearLightboxKeyListener();
    const box = document.querySelector('#photo-lightbox');
    if (!box || box.classList.contains('hidden')) return false;
    releaseVideos(box);
    box.classList.add('hidden');
    box.innerHTML = '';
    const modalOpen = document.querySelector('#modal') && !document.querySelector('#modal').classList.contains('hidden');
    document.body.style.overflow = modalOpen ? 'hidden' : '';
    return true;
  }

  function bindZoomableStage(ctx, targetEl, options) {
    const stage = document.querySelector('#lightbox-stage');
    const outBtn = document.querySelector('#lightbox-zoom-out');
    const resetBtn = document.querySelector('#lightbox-zoom-reset');
    const inBtn = document.querySelector('#lightbox-zoom-in');
    const maxScale = (options && options.maxScale) || 5;
    const isVideoMode = !!(options && options.isVideo);
    const list = (options && options.list) || [];
    const onStep = options && options.onStep;
    let scale = 1;
    let tx = 0;
    let ty = 0;
    const clampScale = value => Math.min(maxScale, Math.max(1, value));

    function applyTransform() {
      if (scale <= 1) {
        scale = 1;
        tx = 0;
        ty = 0;
      } else if (stage && stage.clientWidth) {
        const maxX = Math.max(120, (stage.clientWidth * (scale - 1)) / 2 + 80);
        const maxY = Math.max(120, (stage.clientHeight * (scale - 1)) / 2 + 80);
        tx = Math.max(-maxX, Math.min(maxX, tx));
        ty = Math.max(-maxY, Math.min(maxY, ty));
      }
      if (targetEl && targetEl.style) targetEl.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0) scale(' + scale + ')';
      if (resetBtn) resetBtn.textContent = Math.round(scale * 100) + '%';
      if (outBtn) outBtn.disabled = scale <= 1;
      if (inBtn) inBtn.disabled = scale >= maxScale;
    }

    ctx.on('#lightbox-zoom-in', 'click', () => { scale = clampScale(scale + 0.5); applyTransform(); });
    ctx.on('#lightbox-zoom-out', 'click', () => { scale = clampScale(scale - 0.5); applyTransform(); });
    ctx.on('#lightbox-zoom-reset', 'click', () => { scale = 1; tx = 0; ty = 0; applyTransform(); });

    if (stage && typeof stage.addEventListener === 'function') {
      let mode = 'none';
      let startX = 0;
      let startY = 0;
      let startTx = 0;
      let startTy = 0;
      let pinchDist = 0;
      let pinchScale = 1;
      let lastTap = 0;
      let moved = false;
      let swipeDx = 0;
      let swipeDy = 0;
      const touchDistance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

      stage.addEventListener('touchstart', event => {
        if (!event.touches) return;
        if (event.touches.length === 2) {
          event.preventDefault();
          mode = 'pinch';
          moved = true;
          pinchDist = touchDistance(event.touches);
          pinchScale = scale;
        } else if (event.touches.length === 1) {
          moved = false;
          swipeDx = 0;
          swipeDy = 0;
          startX = event.touches[0].clientX;
          startY = event.touches[0].clientY;
          if (scale > 1) {
            mode = 'pan';
            startTx = tx;
            startTy = ty;
          } else {
            mode = isVideoMode ? 'none' : 'swipe';
          }
        }
      }, { passive: false });

      stage.addEventListener('touchmove', event => {
        if (!event.touches) return;
        if (mode === 'pinch' && event.touches.length === 2) {
          event.preventDefault();
          moved = true;
          if (pinchDist > 0) {
            scale = clampScale(pinchScale * (touchDistance(event.touches) / pinchDist));
            applyTransform();
          }
        } else if (mode === 'pan' && event.touches.length === 1) {
          event.preventDefault();
          const dx = event.touches[0].clientX - startX;
          const dy = event.touches[0].clientY - startY;
          if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
          tx = startTx + dx;
          ty = startTy + dy;
          applyTransform();
        } else if (mode === 'swipe' && event.touches.length === 1) {
          swipeDx = event.touches[0].clientX - startX;
          swipeDy = event.touches[0].clientY - startY;
          if (Math.abs(swipeDx) > 8 || Math.abs(swipeDy) > 8) moved = true;
        }
      }, { passive: false });

      stage.addEventListener('touchend', event => {
        const remaining = event.touches ? event.touches.length : 0;
        if (remaining === 1 && mode === 'pinch') {
          mode = scale > 1 ? 'pan' : 'none';
          startX = event.touches[0].clientX;
          startY = event.touches[0].clientY;
          startTx = tx;
          startTy = ty;
        } else if (remaining === 0) {
          if (mode === 'swipe' && scale === 1 && list.length > 1 && onStep && Math.abs(swipeDx) > 48 && Math.abs(swipeDx) > Math.abs(swipeDy) * 1.4) {
            onStep(swipeDx < 0 ? 1 : -1);
            return;
          }
          if (!moved && !isVideoMode) {
            const now = Date.now();
            if (now - lastTap < 280) {
              scale = scale > 1 ? 1 : 2.2;
              if (scale === 1) { tx = 0; ty = 0; }
              applyTransform();
              lastTap = 0;
            } else {
              lastTap = now;
            }
          }
          mode = 'none';
        }
      });

      stage.addEventListener('wheel', event => {
        event.preventDefault();
        scale = clampScale(scale + (event.deltaY < 0 ? 0.25 : -0.25));
        applyTransform();
      }, { passive: false });
    }

    if (!isVideoMode && targetEl && typeof targetEl.addEventListener === 'function') {
      targetEl.addEventListener('dblclick', () => {
        scale = scale > 1 ? 1 : 2.2;
        if (scale === 1) { tx = 0; ty = 0; }
        applyTransform();
      });
    }
    applyTransform();
  }

  function openLightbox(ctx, src, caption, navList, navIndex) {
    const box = document.querySelector('#photo-lightbox');
    if (!box || !src) return;
    clearLightboxKeyListener();
    const list = Array.isArray(navList) && navList.length ? navList : [{ data: src, caption: caption || '' }];
    const currentIndex = Math.max(0, Math.min(list.length - 1, Number(navIndex) || 0));
    const currentItem = list[currentIndex] || { data: src, caption: caption || '' };
    const currentSrc = currentItem.data || src;
    const currentCaption = currentItem.caption != null ? currentItem.caption : (caption || '');
    const hasPrev = currentIndex > 0;
    const hasNext = currentIndex < list.length - 1;
    const navButtonsHtml = list.length > 1
      ? '<button type="button" id="lightbox-prev"' + (hasPrev ? '' : ' disabled') + ' aria-label="上一项">‹</button>' +
        '<span id="lightbox-nav-info" class="lightbox-nav-info">' + (currentIndex + 1) + ' / ' + list.length + '</span>' +
        '<button type="button" id="lightbox-next"' + (hasNext ? '' : ' disabled') + ' aria-label="下一项">›</button>'
      : '';

    const stepLightbox = delta => {
      const nextIdx = currentIndex + delta;
      if (nextIdx < 0 || nextIdx >= list.length) return;
      releaseVideos(box);
      const nextEntry = list[nextIdx];
      openLightbox(ctx, nextEntry.data, nextEntry.caption || caption || '', list, nextIdx);
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      activeLightboxKeyHandler = event => {
        if (!box || box.classList.contains('hidden')) return;
        if (event.key === 'ArrowLeft' && hasPrev) stepLightbox(-1);
        else if (event.key === 'ArrowRight' && hasNext) stepLightbox(1);
        else if (event.key === 'Escape') closeLightbox();
      };
      document.addEventListener('keydown', activeLightboxKeyHandler);
    }

    const zoomButtonsHtml =
      '<button type="button" id="lightbox-zoom-out" aria-label="缩小">－</button>' +
      '<button type="button" id="lightbox-zoom-reset" aria-label="还原缩放">100%</button>' +
      '<button type="button" id="lightbox-zoom-in" aria-label="放大">＋</button>';

    if (isVideo(currentSrc)) {
      pauseVideos(document.querySelector('#modal-body'));
      const hasNative = hasNativeVideoPlayer();
      box.innerHTML =
        '<div class="lightbox-bar"><div class="lightbox-tools">' +
        navButtonsHtml +
        zoomButtonsHtml +
        (hasNative ? '<button type="button" id="lightbox-native-play">原生播放</button>' : '') +
        '<button type="button" id="lightbox-save" class="primary">保存到相册</button>' +
        '</div><button type="button" id="lightbox-close" class="icon" aria-label="关闭全屏">×</button></div>' +
        '<div id="lightbox-stage" class="lightbox-stage lightbox-stage-video">' +
        renderVideoElement(ctx, 'lightbox-video', currentSrc, { className: 'lightbox-video', preload: 'auto', autoplay: true }) +
        '</div>' +
        (currentCaption ? '<div class="lightbox-caption">' + ctx.esc(currentCaption) + '</div>' : '');
      box.classList.remove('hidden');
      document.body.style.overflow = 'hidden';
      ctx.on('#lightbox-close', 'click', closeLightbox);
      if (list.length > 1) {
        ctx.on('#lightbox-prev', 'click', () => stepLightbox(-1));
        ctx.on('#lightbox-next', 'click', () => stepLightbox(1));
      }
      ctx.on('#lightbox-save', 'click', () => savePhoto(ctx, currentSrc));
      if (hasNative) ctx.on('#lightbox-native-play', 'click', () => launchNativeVideo(currentSrc, currentCaption || '视频播放'));
      bindNativeVideoFallback('#lightbox-video', currentSrc, currentCaption || '视频播放');
      bindZoomableStage(ctx, document.querySelector('#lightbox-video'), { maxScale: 4, isVideo: true, list });
      return;
    }

    box.innerHTML =
      '<div class="lightbox-bar"><div class="lightbox-tools">' +
      navButtonsHtml +
      zoomButtonsHtml +
      '<button type="button" id="lightbox-save" class="primary">保存到相册</button>' +
      '</div><button type="button" id="lightbox-close" class="icon" aria-label="关闭全屏">×</button></div>' +
      '<div id="lightbox-stage" class="lightbox-stage"><img id="lightbox-img" class="lightbox-img" src="' +
      ctx.esc(currentSrc) + '" alt="' + ctx.esc(currentCaption || '照片全屏预览') + '"></div>' +
      (currentCaption ? '<div class="lightbox-caption">' + ctx.esc(currentCaption) + '</div>' : '');
    box.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    ctx.on('#lightbox-close', 'click', closeLightbox);
    if (list.length > 1) {
      ctx.on('#lightbox-prev', 'click', () => stepLightbox(-1));
      ctx.on('#lightbox-next', 'click', () => stepLightbox(1));
    }
    ctx.on('#lightbox-save', 'click', () => savePhoto(ctx, currentSrc));
    bindZoomableStage(ctx, document.querySelector('#lightbox-img'), { maxScale: 5, isVideo: false, list, onStep: stepLightbox });
  }

  function bindPreviewControls(ctx, ids, src, caption, isVid, navList, navIndex) {
    if (!isVid) {
      ctx.on(ids.img, 'click', () => openLightbox(ctx, src, caption, navList, navIndex));
      const previewImg = document.querySelector(ids.img);
      if (previewImg && typeof previewImg.addEventListener === 'function') {
        previewImg.addEventListener('touchstart', event => {
          if (event.touches && event.touches.length === 2) {
            event.preventDefault();
            openLightbox(ctx, src, caption, navList, navIndex);
          }
        }, { passive: false });
      }
    } else bindNativeVideoFallback(ids.video, src, caption);
    if (ids.native && hasNativeVideoPlayer()) {
      ctx.on(ids.native, 'click', () => launchNativeVideo(src, caption));
    }
    ctx.on(ids.fullscreen, 'click', () => openLightbox(ctx, src, caption, navList, navIndex));
    ctx.on(ids.save, 'click', () => savePhoto(ctx, src));
  }

  function bindGallery(ctx, photos, prefix, back) {
    if (!photos || !photos.length) return;
    ctx.allOn('[data-photo-view]', 'click', button => {
      if (!button.dataset.photoView.startsWith(prefix + '-')) return;
      const index = Number(button.dataset.photoView.slice(prefix.length + 1));
      const photo = photos[index];
      if (!photo) return;
      const video = isVideo(photo);
      const hasNative = video && hasNativeVideoPlayer();
      const previewMedia = video
        ? renderVideoElement(ctx, 'gallery-preview-video', photo.data)
        : '<img id="gallery-preview-img" class="photo-preview clickable" src="' + ctx.esc(photo.data) + '" alt="' + ctx.esc(photo.caption || '照片') + '">';

      ctx.modal(
        video ? '视频预览' : '照片预览',
        previewMedia +
          (photo.caption ? '<p>' + ctx.esc(photo.caption) + '</p>' : '') +
          '<div class="actions"><button id="preview-fullscreen" class="outline">' + (video ? '全屏播放' : '全屏 / 放大') + '</button>' +
          (hasNative ? '<button id="preview-native-play" class="outline">原生播放</button>' : '') +
          '<button id="preview-save-photo" class="primary">保存到相册</button></div>' +
          '<button id="photo-back" class="outline" style="width:100%;margin-top:8px">返回记录</button>'
      );

      bindPreviewControls(ctx, {
        img: '#gallery-preview-img',
        video: '#gallery-preview-video',
        native: '#preview-native-play',
        fullscreen: '#preview-fullscreen',
        save: '#preview-save-photo',
      }, photo.data, photo.caption || (video ? '视频播放' : ''), video, photos, index);

      ctx.on('#photo-back', 'click', () => {
        if (ctx.popModal) ctx.popModal(true);
        else if (back) back();
      });
    });
  }

  function buildMediaRecord(state, event, item, photo) {
    const C = root.IdolCore;
    if (!item) {
      const isPhoneEvent = !!(event.standalone_phone || event.event_type === 'phone_photo');
      const isOtherEvent = !!(event.standalone_merch || event.event_type === 'merch_only');
      return {
        photo,
        event,
        item: null,
        category: isPhoneEvent ? 'phone' : isOtherEvent ? 'other' : 'event',
        date: String(event.date || '').slice(0, 10),
        members: [],
        groups: C.names(event.performing_groups),
      };
    }
    const itemKind = C.kind(item);
    const isProd = itemKind === 'merch' || itemKind === 'special_drink';
    const phone = C.isPhone(item, event);
    const category = phone ? 'phone' : isProd ? 'other' : 'cheki';
    const rawDate = (event.standalone_phone && (event.interactions || []).length === 1)
      ? (event.date || item.shot_at || '')
      : isProd
        ? (event.date || '')
        : (item.shot_at || event.date || '');
    return {
      photo,
      event,
      item,
      category,
      date: String(rawDate).slice(0, 10),
      members: C.linkedMemberIds(item, state),
      groups: C.itemGroups(item, state, event),
    };
  }

  function albumRows(state) {
    const rows = [];
    for (const event of state.records) {
      for (const photo of event.attachments || []) rows.push(buildMediaRecord(state, event, null, photo));
      for (const item of event.interactions || []) {
        for (const photo of item.attachments || []) rows.push(buildMediaRecord(state, event, item, photo));
      }
    }
    return rows.sort((a, b) => b.date.localeCompare(a.date) || String(b.photo.id).localeCompare(String(a.photo.id)));
  }

  function openMediaDetail(ctx, row, siblings) {
    const liveCtx = ctx.fresh ? ctx.fresh() : ctx;
    const C = liveCtx.C;
    const itemKind = row.item ? C.kind(row.item) : '';
    const isProd = itemKind === 'merch' || itemKind === 'special_drink';
    const video = isVideo(row.photo);
    const hasNative = video && hasNativeVideoPlayer();
    const hasAvatar = !!(root.IdolPeople && typeof root.IdolPeople.avatar === 'function');
    const typeLine = isProd ? liveCtx.detailLine('消费类别', (itemKind === 'special_drink' ? '特调' : '周边') + ' · ' + C.itemName(row.item)) : '';

    const memberChipsHtml = row.members.length
      ? '<div class="detail-line detail-line-chips"><span>成员</span><div class="chips event-org-chips">' + row.members.map(id => {
          const profile = C.resolveMember(liveCtx.state, id);
          return '<button type="button" class="organizer-chip" data-album-member="' + liveCtx.esc(id) + '">' +
            (hasAvatar ? root.IdolPeople.avatar(liveCtx, profile, 'sm') : '') +
            '<span>' + liveCtx.esc(C.memberLabel(profile, liveCtx.state)) + '</span></button>';
        }).join('') + '</div></div>'
      : '';
    const showGroups = (isProd || (row.item && C.isGroupItem(row.item)) || !row.members.length) && row.groups.length;
    const groupChipsHtml = showGroups
      ? '<div class="detail-line detail-line-chips"><span>团体</span><div class="chips event-org-chips">' + row.groups.map(groupName =>
          '<button type="button" class="organizer-chip" data-album-group="' + liveCtx.esc(groupName) + '">' +
          (hasAvatar ? root.IdolPeople.avatar(liveCtx, C.groupProfile(liveCtx.state, groupName), 'sm') : '') +
          '<span>' + liveCtx.esc(groupName) + '</span></button>'
        ).join('') + '</div></div>'
      : '';
    const targetLine = (memberChipsHtml || groupChipsHtml)
      ? (memberChipsHtml + groupChipsHtml)
      : liveCtx.detailLine('归属', itemKind === 'merch' ? '周边记录' : itemKind === 'special_drink' ? '特调记录' : '活动照片');
    const eventLine = row.event.standalone_phone
      ? liveCtx.detailLine('所属活动', '未绑定具体活动')
      : '<div class="detail-line"><span>所属活动</span><span class="detail-links"><button type="button" class="detail-link-btn" id="album-event-link">' +
        liveCtx.esc(row.event.event_name) + ' ›</button></span></div>';
    const switcherHtml = Array.isArray(siblings) && siblings.length > 1
      ? '<div class="media-switcher" aria-label="同条记录媒体切换">' + siblings.map((sib, idx) =>
          '<button type="button" class="media-switch-btn' + (sib.photo.id === row.photo.id ? ' active' : '') + '" data-media-switch="' + idx + '">' +
          renderMediaThumbnail(liveCtx, sib.photo, '媒体 ' + (idx + 1)) + '</button>'
        ).join('') + '</div>'
      : '';

    const lightboxCaption = row.photo.caption || (row.item ? C.itemName(row.item) : row.event.event_name);
    const navKey = Array.isArray(siblings) && siblings.length > 1
      ? 'media-group:' + row.event.id + ':' + (row.item ? (row.item.id || row.event.interactions.indexOf(row.item)) : 'event')
      : 'album-photo:' + row.photo.id;

    const previewMedia = video
      ? renderVideoElement(liveCtx, 'album-preview-video', row.photo.data)
      : '<img id="album-preview-img" class="photo-preview clickable" src="' + liveCtx.esc(row.photo.data) + '" alt="照片预览">';

    liveCtx.modal(
      video ? '视频详情' : '照片详情',
      previewMedia +
        switcherHtml +
        liveCtx.detailLine('日期', row.date.slice(0, 10)) +
        typeLine +
        targetLine +
        eventLine +
        (row.photo.caption ? '<p>' + liveCtx.esc(row.photo.caption) + '</p>' : '') +
        '<div class="actions"><button id="album-fullscreen" class="outline">' + (video ? '全屏播放' : '全屏 / 放大') + '</button>' +
        (hasNative ? '<button id="album-native-play" class="outline">原生播放</button>' : '') +
        '<button id="album-save-photo" class="primary">保存到相册</button></div>' +
        '<div class="actions"><button id="album-open-record" class="outline">查看原记录</button>' +
        (row.item && C.kind(row.item) === 'phone' ? '<button id="album-edit-phone" class="primary">编辑手机合影</button>' : '') +
        '</div>',
      false,
      { key: navKey, restore: () => openMediaDetail(liveCtx.fresh ? liveCtx.fresh() : liveCtx, row, siblings) }
    );

    const navPhotos = Array.isArray(siblings) && siblings.length > 1
      ? siblings.map(sib => ({ data: sib.photo.data, caption: sib.photo.caption || lightboxCaption }))
      : [{ data: row.photo.data, caption: lightboxCaption }];
    const navIndex = Array.isArray(siblings) && siblings.length > 1
      ? Math.max(0, siblings.findIndex(sib => sib.photo.id === row.photo.id))
      : 0;

    bindPreviewControls(liveCtx, {
      img: '#album-preview-img',
      video: '#album-preview-video',
      native: '#album-native-play',
      fullscreen: '#album-fullscreen',
      save: '#album-save-photo',
    }, row.photo.data, lightboxCaption, video, navPhotos, navIndex);

    liveCtx.on('#album-open-record', 'click', () => liveCtx.onEvent(row.event.id));
    liveCtx.on('#album-event-link', 'click', () => liveCtx.onEvent(row.event.id));
    liveCtx.allOn('[data-album-member]', 'click', btn => {
      if (liveCtx.onMember) liveCtx.onMember(btn.dataset.albumMember);
    });
    liveCtx.allOn('[data-album-group]', 'click', btn => {
      if (liveCtx.onGroup) liveCtx.onGroup(btn.dataset.albumGroup);
    });
    liveCtx.on('#album-edit-phone', 'click', () => {
      liveCtx.onEditItem(row.event.id, row.event.interactions.indexOf(row.item), null, 'phone');
    });
    if (Array.isArray(siblings) && siblings.length > 1) {
      liveCtx.allOn('[data-media-switch]', 'click', btn => {
        const nextRow = siblings[Number(btn.dataset.mediaSwitch)];
        if (nextRow && nextRow.photo.id !== row.photo.id) openMediaDetail(liveCtx, nextRow, siblings);
      });
    }
  }

  function openItemMedia(ctx, eventId, itemIndex, photoIndex) {
    const liveCtx = ctx.fresh ? ctx.fresh() : ctx;
    const event = ((liveCtx.state && liveCtx.state.records) || []).find(record => record.id === eventId);
    if (!event) return;
    const item = (itemIndex != null && itemIndex >= 0 && Number.isInteger(Number(itemIndex)))
      ? (event.interactions || [])[Number(itemIndex)]
      : null;
    const attachments = item ? (item.attachments || []) : (event.attachments || []);
    if (!attachments.length) return;
    const siblings = attachments.map(photo => buildMediaRecord(liveCtx.state, event, item, photo));
    const idx = Math.max(0, Math.min(siblings.length - 1, Number(photoIndex) || 0));
    openMediaDetail(liveCtx, siblings[idx], siblings);
  }

  function page(ctx) {
    const years = Array.from(new Set(albumRows(ctx.state).map(row => row.date.slice(0, 4)).filter(y => /^\d{4}$/.test(y))))
      .sort((a, b) => b.localeCompare(a));
    if (albumViewState.year && !years.includes(albumViewState.year)) albumViewState.year = '';
    const yearOptions = [['', '全部年份'], ...years.map(year => [year, year + '年'])];
    return '<div class="row"><h1>照片</h1><button id="add-phone-photo" class="primary compact">＋ 手机合影</button></div>' +
      '<div class="segmented album-segmented">' +
      Object.entries(ALBUM_CATEGORY_LABELS)
        .map(([key, label]) => '<button data-album-category="' + key + '" class="' + (key === albumViewState.category ? 'active' : '') + '">' + label + '</button>')
        .join('') +
      '</div>' +
      '<div class="media-filter-row">' +
      '<div class="media-filter-chips">' +
      Object.entries(ALBUM_MEDIA_LABELS)
        .map(([key, label]) => '<button type="button" data-album-media="' + key + '" class="' + (key === albumViewState.mediaType ? 'active' : '') + '">' + label + '</button>')
        .join('') +
      '</div>' +
      '<select id="album-year" class="album-year-select" aria-label="按年份筛选">' +
      yearOptions.map(([val, text]) => '<option value="' + ctx.esc(val) + '"' + (val === albumViewState.year ? ' selected' : '') + '>' + ctx.esc(text) + '</option>').join('') +
      '</select>' +
      '</div>' +
      '<input id="album-search" class="search" autocomplete="off" placeholder="搜索活动、成员、团体或照片/视频说明" value="' + ctx.esc(albumViewState.query) + '">' +
      '<div id="album-results"></div>';
  }

  function bindPage(ctx) {
    function getSubtitle(row) {
      if (row.event.standalone_phone) return '独立手机合影';
      if (row.item) {
        const itemKind = ctx.C.kind(row.item);
        if (itemKind === 'merch') return '周边 · ' + (row.event.event_name || '未命名活动');
        if (itemKind === 'special_drink') return '特调 · ' + (row.event.event_name || '未命名活动');
        return row.event.event_name || '未命名活动';
      }
      return (row.event.standalone_merch || row.event.event_type === 'merch_only') ? '周边图片' : '演出合影';
    }

    function renderAlbumResults() {
      const rows = albumRows(ctx.state).filter(row => {
        if (albumViewState.category !== 'all' && row.category !== albumViewState.category) return false;
        const vid = isVideo(row.photo);
        if (albumViewState.mediaType === 'video' && !vid) return false;
        if (albumViewState.mediaType === 'image' && vid) return false;
        if (albumViewState.year && !row.date.startsWith(albumViewState.year)) return false;
        return ctx.C.search({
          event: row.event.event_name,
          item: row.item ? ctx.C.itemName(row.item) : '',
          note: row.item && row.item.note,
          caption: row.photo.caption,
          group: row.item && row.item.group_name,
          groups: row.groups,
          members: row.members.map(id => ctx.C.resolveMember(ctx.state, id)),
        }, albumViewState.query, root.IdolPinyin);
      });
      const videoCount = rows.filter(row => isVideo(row.photo)).length;
      document.querySelector('#album-results').innerHTML =
        '<p class="subtle">' + (videoCount ? rows.length + ' 项媒体（含 ' + videoCount + ' 个视频）' : rows.length + ' 张照片') + ' · 时间由近到远</p>' +
        '<div class="photo-grid">' +
        rows.slice(0, albumViewState.limit).map((row, index) =>
          '<button class="album-card" data-album-photo="' + index + '">' +
          renderMediaThumbnail(ctx, row.photo, '记录照片') +
          '<strong>' + ctx.esc(row.item ? ctx.C.itemName(row.item) : row.event.event_name) + '</strong>' +
          '<small>' + ctx.esc(row.date.slice(0, 10)) + '</small>' +
          '<small>' + ctx.esc(getSubtitle(row)) + '</small>' +
          '</button>'
        ).join('') +
        '</div>' +
        (rows.length ? '' : ctx.empty('暂无匹配的媒体，可添加手机合影或在原记录中添加照片')) +
        (rows.length > albumViewState.limit ? '<button id="album-more" class="outline" style="width:100%">再显示 30 项</button>' : '');

      ctx.allOn('[data-album-photo]', 'click', button => {
        const row = rows[Number(button.dataset.albumPhoto)];
        if (!row) return;
        const container = row.item ? (row.item.attachments || []) : (row.event.attachments || []);
        const siblings = container.length > 1 ? container.map(photo => buildMediaRecord(ctx.state, row.event, row.item, photo)) : null;
        openMediaDetail(ctx, row, siblings);
      });
      ctx.on('#album-more', 'click', () => {
        albumViewState.limit += 30;
        renderAlbumResults();
      });
    }

    ctx.on('#add-phone-photo', 'click', () => ctx.onEditItem(null, null, null, 'phone'));
    ctx.allOn('[data-album-category]', 'click', button => {
      albumViewState.category = button.dataset.albumCategory;
      albumViewState.limit = 30;
      document.querySelectorAll('[data-album-category]').forEach(control => control.classList.toggle('active', control === button));
      renderAlbumResults();
    });
    ctx.allOn('[data-album-media]', 'click', button => {
      albumViewState.mediaType = button.dataset.albumMedia;
      albumViewState.limit = 30;
      document.querySelectorAll('[data-album-media]').forEach(control => control.classList.toggle('active', control === button));
      renderAlbumResults();
    });
    ctx.on('#album-year', 'change', event => {
      albumViewState.year = event.target.value;
      albumViewState.limit = 30;
      renderAlbumResults();
    });
    let composing = false;
    let searchTimer = null;
    const useDebounce = typeof root.requestAnimationFrame === 'function';
    const onAlbumSearch = event => {
      if (event.isComposing || composing) return;
      const val = event.target.value;
      const type = event.type;
      if (useDebounce && type === 'input') {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          albumViewState.query = val;
          albumViewState.limit = 30;
          renderAlbumResults();
        }, 80);
      } else {
        if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
        albumViewState.query = val;
        if (type === 'input' || type === 'compositionend') albumViewState.limit = 30;
        renderAlbumResults();
      }
    };
    ctx.on('#album-search', 'compositionstart', () => { composing = true; });
    ctx.on('#album-search', 'compositionend', event => { composing = false; onAlbumSearch(event); });
    ctx.on('#album-search', 'input', onAlbumSearch);
    renderAlbumResults();
  }

  root.onNativePhotos = (token, list) => {
    const receive = photoPickerCallbacks.get(token);
    photoPickerCallbacks.delete(token);
    if (receive) receive(Array.isArray(list) ? list : (list == null ? [] : [list]));
  };

  root.onNativePhoto = (token, data) => {
    root.onNativePhotos(token, data == null ? [] : [data]);
  };

  root.IdolPhotos = {
    editor,
    gallery,
    bindGallery,
    page,
    bindPage,
    albumRows,
    openMediaDetail,
    openItemMedia,
    openLightbox,
    closeLightbox,
    pauseVideos,
    releaseVideos,
    isVideo,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
