/* ES5 resolver for DonghuaStream: Dailymotion HLS + TR/EN subtitles & OK.ru 4K/1080p MP4. */
(function (root) {
  'use strict';
  var context = root.FilmPlugins.context();

  function cleanUrl(u) {
    return String(u || '')
      .replace(/\\u0026/gi, '&')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&')
      .replace(/^\s+|\s+$/g, '');
  }

  function decodeBase64(b64) {
    try {
      if (typeof atob === 'function') return atob(b64);
    } catch (ignore) {}
    return '';
  }

  function extractEmbeds(html) {
    var out = [],
      seen = {};
    function push(u) {
      u = cleanUrl(u);
      if (/^\/\//.test(u)) u = 'https:' + u;
      if (!/^https?:\/\//i.test(u) || seen[u]) return;
      seen[u] = true;
      out.push(u);
    }
    var reOpt = /<option[^>]+value=["']([A-Za-z0-9+/=]{16,})["']/gi,
      m;
    while ((m = reOpt.exec(html)) !== null) {
      var dec = decodeBase64(m[1]);
      var im = /src=["']([^"']+)["']/i.exec(dec);
      if (im) push(im[1]);
    }
    var reIf = /<iframe[^>]+(?:src|data-src)=["']([^"']+)["']/gi;
    while ((m = reIf.exec(html)) !== null) push(m[1]);
    return out;
  }

  function resolveDailymotion(client, embedUrl, deadline, pkgKey) {
    var m = /[?&]video=([a-zA-Z0-9]+)/i.exec(embedUrl) || /\/video\/([a-zA-Z0-9]+)/i.exec(embedUrl);
    if (!m) return Promise.resolve([]);
    var metaUrl = 'https://www.dailymotion.com/player/metadata/video/' + m[1];
    return client.get(metaUrl, 'https://www.dailymotion.com/', {}, { deadline: deadline }).then(
      function (r) {
        var j;
        try {
          j = JSON.parse(String(r.body || '{}'));
        } catch (e) {
          return [];
        }
        var quals = (j.qualities && j.qualities.auto) || [];
        var hlsUrl = '';
        for (var i = 0; i < quals.length; i++) {
          if (quals[i] && quals[i].url) {
            hlsUrl = quals[i].url;
            break;
          }
        }
        if (!hlsUrl) return [];
        var subs = [],
          subData = (j.subtitles && j.subtitles.data) || {};
        ['tr', 'en'].forEach(function (code) {
          var s = subData[code];
          if (s && s.urls && s.urls[0]) {
            subs.push({
              url: s.urls[0],
              lang: code,
              label: code === 'tr' ? 'Türkçe (Dailymotion)' : 'İngilizce (Dailymotion)'
            });
          }
        });
        Object.keys(subData).forEach(function (code) {
          if (code === 'tr' || code === 'en') return;
          var s = subData[code];
          if (s && s.urls && s.urls[0]) {
            subs.push({ url: s.urls[0], lang: code, label: s.label || code.toUpperCase() });
          }
        });
        return [
          {
            id: 'dm-' + m[1],
            label: 'Dailymotion · HLS' + (subData.tr ? ' (TR Altyazı)' : ''),
            type: 'hls',
            url: hlsUrl,
            referer: 'https://www.dailymotion.com/',
            packageKey: pkgKey,
            subtitles: subs
          }
        ];
      },
      function () {
        return [];
      }
    );
  }

  function resolveOkRu(client, embedUrl, deadline, pkgKey) {
    var m = /ok\.ru\/videoembed\/(\d+)/i.exec(embedUrl);
    if (!m) return Promise.resolve([]);
    var url = 'https://ok.ru/videoembed/' + m[1] + '?nochat=1';
    return client.get(url, 'https://donghuastream.org/', {}, { deadline: deadline }).then(
      function (r) {
        var html = String(r.body || ''),
          dm = /data-options=["']([^"']+)["']/i.exec(html);
        if (!dm) return [];
        var meta;
        try {
          var opts = JSON.parse(dm[1].replace(/&quot;/g, '"'));
          meta =
            typeof opts.flashvars.metadata === 'string'
              ? JSON.parse(opts.flashvars.metadata)
              : opts.flashvars.metadata;
        } catch (e) {
          return [];
        }
        var out = [],
          rank = { ultra: '4K 2160p', quad: '1440p', full: '1080p', hd: '720p', sd: '480p' };
        var vids = (meta && meta.videos) || [];
        ['ultra', 'quad', 'full', 'hd', 'sd'].forEach(function (qName) {
          for (var i = 0; i < vids.length; i++) {
            if (vids[i] && vids[i].name === qName && vids[i].url) {
              out.push({
                id: 'okru-' + m[1] + '-' + qName,
                label: 'OK.ru · ' + rank[qName],
                type: 'mp4',
                url: vids[i].url,
                referer: 'https://ok.ru/',
                packageKey: pkgKey,
                subtitles: []
              });
              break;
            }
          }
        });
        return out;
      },
      function () {
        return [];
      }
    );
  }

  context.registerResolver({
    create: function (ctx) {
      var client = ctx.createClient(),
        generation = 0;

      return {
        resolve: function (input, deadline) {
          var token = generation;
          var pageUrl = (input && (input.pageUrl || input.url)) || '';
          if (!pageUrl) return Promise.reject(new Error('Bölüm adresi bulunamadı.'));

          function checkCancelled() {
            if (token !== generation) {
              var e = new Error('Cancelled');
              e.cancelled = true;
              throw e;
            }
          }

          return client.get(pageUrl, 'https://donghuastream.org/', {}, { deadline: deadline }).then(function (r1) {
            checkCancelled();
            var embeds = extractEmbeds(String(r1.body || ''));
            var dmUrls = embeds.filter(function (u) {
              return /dailymotion\.com/i.test(u);
            });
            var okUrls = embeds.filter(function (u) {
              return /ok\.ru\/videoembed/i.test(u);
            });

            var jobs = [];
            if (dmUrls[0]) jobs.push(resolveDailymotion(client, dmUrls[0], deadline, ctx.key));
            if (okUrls[0]) jobs.push(resolveOkRu(client, okUrls[0], deadline, ctx.key));

            if (!jobs.length) throw new Error('Oynatılabilir kaynak (Dailymotion / OK.ru) bulunamadı.');

            return Promise.all(jobs).then(function (groups) {
              checkCancelled();
              var sources = [];
              groups.forEach(function (g) {
                sources = sources.concat(g);
              });
              if (!sources.length) throw new Error('Video akışı çözülemedi.');
              return sources;
            });
          });
        },
        cancel: function () {
          generation++;
          if (client.cancelAll) client.cancelAll();
        }
      };
    }
  });
})(window);
