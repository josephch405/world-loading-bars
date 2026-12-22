// Hand-rolled line chart for the detail pages, replacing Chart.js
// (208 KB from jsDelivr) with the one chart type these pages use.
// Accepts the same config shape the pages already pass to `new Chart(...)`:
// a single line dataset, category labels, optional y max / suggestedMax /
// stepSize / logarithmic scale, tick + tooltip label callbacks, stepped
// lines and tension. Styling is the house palette the old restyle layer
// forced onto Chart.js, so the charts look the same as before.
(function () {
    'use strict';

    var INK = '#1c1b19';
    var MUTED = '#6f6b62';
    var RULE = '#d9d4c8';
    var PAPER = '#f6f4ee';
    var ACCENT = '#c4410c';
    var MONO = "'IBM Plex Mono', ui-monospace, Menlo, monospace";
    var TICK_FONT = '11px ' + MONO;
    var TOOLTIP_FONT = '12px ' + MONO;

    function fmt(v) {
        if (Number.isInteger(v)) return v.toLocaleString('en-US');
        return String(Math.round(v * 1000) / 1000);
    }

    // "Nice" linear ticks covering [min, max], at most ~11 of them,
    // mirroring Chart.js's 1/2/5 step choice. Returns {min, max, ticks}.
    function linearTicks(min, max, stepSize) {
        if (stepSize) {
            var top = Math.ceil(max / stepSize) * stepSize;
            var fixed = [];
            for (var v = min; v <= top + 1e-9; v += stepSize) fixed.push(Math.round(v * 1e9) / 1e9);
            return { min: min, max: top, ticks: fixed };
        }
        var range = max - min || 1;
        var rawStep = range / 10;
        var mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
        var step = [1, 2, 5, 10].map(function (m) { return m * mag; })
            .find(function (s) { return range / s <= 10; }) || 10 * mag;
        var lo = Math.floor(min / step) * step;
        var hi = Math.ceil(max / step) * step;
        var ticks = [];
        for (var t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t * 1e9) / 1e9);
        return { min: lo, max: hi, ticks: ticks };
    }

    function logTicks(min, max) {
        var lo = Math.pow(10, Math.floor(Math.log10(min)));
        var hi = Math.pow(10, Math.ceil(Math.log10(max)));
        var ticks = [];
        for (var v = lo; v <= hi; v *= 10) ticks.push(v);
        return { min: lo, max: hi, ticks: ticks };
    }

    window.Chart = class {
        constructor(target, cfg) {
            this.canvas = target.canvas || target;
            this.ctx = target.canvas ? target : this.canvas.getContext('2d');
            this.cfg = cfg;
            this.hover = -1;
            this.progress = 1;

            var ds = cfg.data.datasets[0];
            var y = ((cfg.options || {}).scales || {}).y || {};
            this.log = y.type === 'logarithmic';
            var dataMax = Math.max.apply(null, ds.data);
            var dataMin = Math.min.apply(null, ds.data);
            var max = y.max != null ? y.max
                : Math.max(dataMax, y.suggestedMax != null ? y.suggestedMax : -Infinity);
            var min = this.log ? dataMin : (y.beginAtZero ? Math.min(0, dataMin) : dataMin);
            this.scale = this.log ? logTicks(min, max) : linearTicks(min, max, y.ticks && y.ticks.stepSize);
            // A hard max stays hard even if nice-tick rounding overshoots it.
            if (y.max != null && !this.log) {
                this.scale.max = y.max;
                this.scale.ticks = this.scale.ticks.filter(function (t) { return t <= y.max; });
                if (this.scale.ticks[this.scale.ticks.length - 1] !== y.max) this.scale.ticks.push(y.max);
            }

            this.canvas.style.display = 'block';
            this.canvas.style.width = '100%';
            this.canvas.style.height = '100%';
            this.canvas.style.touchAction = 'pan-y';

            var self = this;
            var onPointer = function (e) {
                var r = self.canvas.getBoundingClientRect();
                self.setHover(self.nearest(e.clientX - r.left));
            };
            this.canvas.addEventListener('pointermove', onPointer);
            // Tap (touch) fires pointerdown without a preceding move.
            this.canvas.addEventListener('pointerdown', onPointer);
            this.canvas.addEventListener('pointerleave', function () { self.setHover(-1); });
            if (window.ResizeObserver) {
                new window.ResizeObserver(function () { self.draw(); }).observe(this.canvas.parentElement || this.canvas);
            } else {
                window.addEventListener('resize', function () { self.draw(); });
            }

            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                this.draw();
            } else {
                this.progress = 0;
                var start = null;
                var step = function (now) {
                    if (start === null) start = now;
                    var t = Math.min(1, (now - start) / 1000);
                    self.progress = 1 - Math.pow(1 - t, 4); // easeOutQuart, Chart.js default
                    self.draw();
                    if (t < 1) requestAnimationFrame(step);
                };
                requestAnimationFrame(step);
            }
        }

        setHover(i) {
            if (i !== this.hover) { this.hover = i; this.draw(); }
        }

        nearest(px) {
            if (!this.plot) return -1;
            var n = this.cfg.data.labels.length;
            var i = Math.round((px - this.plot.left) / (this.plot.width / Math.max(1, n - 1)));
            return Math.max(0, Math.min(n - 1, i));
        }

        draw() {
            var canvas = this.canvas, ctx = this.ctx, cfg = this.cfg;
            var parent = canvas.parentElement;
            var w = parent ? parent.clientWidth : canvas.clientWidth;
            var h = parent ? parent.clientHeight : canvas.clientHeight;
            if (!w || !h) return;
            var dpr = window.devicePixelRatio || 1;
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                canvas.width = Math.round(w * dpr);
                canvas.height = Math.round(h * dpr);
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, w, h);

            var labels = cfg.data.labels;
            var ds = cfg.data.datasets[0];
            var yOpts = ((cfg.options || {}).scales || {}).y || {};
            var tickCb = yOpts.ticks && yOpts.ticks.callback;
            var tickText = function (v) { return tickCb ? String(tickCb(v)) : fmt(v); };

            ctx.font = TICK_FONT;
            var yLabelW = Math.max.apply(null, this.scale.ticks.map(function (t) {
                return ctx.measureText(tickText(t)).width;
            }));
            var plot = this.plot = {
                left: yLabelW + 10,
                top: 6,
                width: w - yLabelW - 10 - 8,
                height: h - 6 - 24
            };
            var scale = this.scale, log = this.log;
            var X = function (i) { return plot.left + plot.width * (labels.length === 1 ? 0.5 : i / (labels.length - 1)); };
            var Y = function (v) {
                var f = log
                    ? (Math.log10(Math.max(v, scale.min)) - Math.log10(scale.min)) /
                      (Math.log10(scale.max) - Math.log10(scale.min))
                    : (v - scale.min) / (scale.max - scale.min);
                return plot.top + plot.height * (1 - f);
            };
            var baseY = Y(scale.min);
            // Animated value: grows from the axis, like Chart.js's default.
            var progress = this.progress;
            var shown = ds.data.map(function (v) {
                return log
                    ? Math.pow(10, Math.log10(scale.min) + (Math.log10(Math.max(v, scale.min)) - Math.log10(scale.min)) * progress)
                    : scale.min + (v - scale.min) * progress;
            });
            var pts = shown.map(function (v, i) { return { x: X(i), y: Y(v) }; });

            // Grid + y tick labels.
            ctx.strokeStyle = RULE;
            ctx.fillStyle = MUTED;
            ctx.lineWidth = 1;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            scale.ticks.forEach(function (t) {
                var y = Y(t);
                ctx.beginPath();
                ctx.moveTo(plot.left, y);
                ctx.lineTo(plot.left + plot.width, y);
                ctx.stroke();
                ctx.fillText(tickText(t), plot.left - 8, y);
            });
            // Vertical gridlines + x labels, thinned so they never overlap.
            var labelW = Math.max.apply(null, labels.map(function (l) { return ctx.measureText(String(l)).width; }));
            var skip = Math.max(1, Math.ceil((labelW + 12) / (plot.width / Math.max(1, labels.length - 1))));
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            labels.forEach(function (l, i) {
                var x = X(i);
                ctx.beginPath();
                ctx.moveTo(x, plot.top);
                ctx.lineTo(x, plot.top + plot.height);
                ctx.stroke();
                if (i % skip === 0 || i === labels.length - 1) {
                    ctx.fillText(String(l), Math.max(labelW / 2, Math.min(w - labelW / 2, x)), plot.top + plot.height + 8);
                }
            });

            // Line path (stepped, tension-smoothed, or straight).
            var path = function () {
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y);
                for (var i = 1; i < pts.length; i++) {
                    if (ds.stepped) {
                        ctx.lineTo(pts[i].x, pts[i - 1].y);
                        ctx.lineTo(pts[i].x, pts[i].y);
                    } else if (ds.tension) {
                        var p0 = pts[i - 2] || pts[i - 1], p1 = pts[i - 1], p2 = pts[i], p3 = pts[i + 1] || p2;
                        var t = ds.tension;
                        ctx.bezierCurveTo(
                            p1.x + (p2.x - p0.x) * t / 3, p1.y + (p2.y - p0.y) * t / 3,
                            p2.x - (p3.x - p1.x) * t / 3, p2.y - (p3.y - p1.y) * t / 3,
                            p2.x, p2.y);
                    } else {
                        ctx.lineTo(pts[i].x, pts[i].y);
                    }
                }
            };
            if (ds.fill !== false) {
                path();
                ctx.lineTo(pts[pts.length - 1].x, baseY);
                ctx.lineTo(pts[0].x, baseY);
                ctx.closePath();
                ctx.fillStyle = 'rgba(28, 27, 25, 0.05)';
                ctx.fill();
            }
            path();
            ctx.strokeStyle = INK;
            ctx.lineWidth = 2;
            ctx.lineJoin = 'round';
            ctx.stroke();

            // Points: ink, with the latest in accent.
            pts.forEach(function (p, i) {
                var last = i === pts.length - 1;
                ctx.beginPath();
                ctx.arc(p.x, p.y, i === this.hover ? 6 : (last ? 5 : 3), 0, Math.PI * 2);
                ctx.fillStyle = last ? ACCENT : INK;
                ctx.fill();
                ctx.strokeStyle = PAPER;
                ctx.lineWidth = 1.5;
                ctx.stroke();
            }, this);

            if (this.hover >= 0 && this.progress === 1) this.tooltip(pts[this.hover], w);
        }

        tooltip(p, w) {
            var ctx = this.ctx, cfg = this.cfg, i = this.hover;
            var ds = cfg.data.datasets[0];
            var cb = (((cfg.options || {}).plugins || {}).tooltip || {}).callbacks || {};
            var title = String(cfg.data.labels[i]);
            var body = cb.label
                ? String(cb.label({ parsed: { y: ds.data[i] }, dataIndex: i, dataset: ds, label: title }))
                : ds.label + ': ' + fmt(ds.data[i]);
            ctx.font = TOOLTIP_FONT;
            var bw = Math.max(ctx.measureText(title).width, ctx.measureText(body).width) + 20;
            var bh = 52;
            var bx = Math.max(0, Math.min(w - bw, p.x - bw / 2));
            var by = p.y - bh - 12;
            if (by < 0) by = p.y + 12;
            ctx.fillStyle = INK;
            ctx.fillRect(bx, by, bw, bh);
            ctx.fillStyle = PAPER;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(title, bx + 10, by + 10);
            ctx.fillText(body, bx + 10, by + 28);
        }
    };
})();
