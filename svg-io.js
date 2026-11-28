'use strict';

const SVG_NS = 'http://www.w3.org/2000/svg';

function exportSVG() {
    const width = 1000;
    const height = 600;

    const svg = document.createElementNS(SVG_NS, 'svg');

    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    // Preserve SketchyScore settings.
    svg.setAttribute('data-sketchyscore', '1');
    svg.setAttribute('data-duration', seconds);

    for (const s of strokes) {
        if (!s.points.length) continue;

        const element = document.createElementNS(
            SVG_NS, 'polyline'
        );

        const points = s.points.map(([x, y]) =>
            `${x * width},${y * height}`
        ).join(' ');

        element.setAttribute('points', points);
        element.setAttribute('stroke', brushes[s.ink].color);
        element.setAttribute('stroke-width', '3');
        element.setAttribute('stroke-linecap', 'round');
        element.setAttribute('stroke-linejoin', 'round');
        element.setAttribute('fill', 'none');

        // Preserve the original instrument.
        element.setAttribute('data-ink', s.ink);

        svg.appendChild(element);
    }

    const xml = new XMLSerializer().serializeToString(svg);

    const blob = new Blob([xml], {
        type: 'image/svg+xml;charset=utf-8'
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = 'score.svg';
    link.click();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('exportSVG').onclick = exportSVG;

function importSVG(text) {
    const parser = new DOMParser();

    const doc = parser.parseFromString(
        text, 'image/svg+xml'
    );

    if (doc.querySelector('parsererror'))
        throw new Error('Invalid SVG file');

    const root = doc.documentElement;

    if (root.localName !== 'svg')
        throw new Error('Not an SVG document');

    // Determine the SVG coordinate system.
    const view = root.getAttribute('viewBox');

    let vx = 0;
    let vy = 0;
    let vw = parseFloat(root.getAttribute('width')) || 1000;
    let vh = parseFloat(root.getAttribute('height')) || 600;

    if (view) {
        [vx, vy, vw, vh] = view.trim()
            .split(/[\s,]+/)
            .map(Number);
    }

    if (![vx, vy, vw, vh].every(Number.isFinite) ||
        vw <= 0 || vh <= 0)
        throw new Error('Invalid SVG dimensions');

    const imported = [];

    // Only copy supported geometry.
    // Never insert the uploaded SVG directly into the page.
    const geometry = new Set([
        'line', 'polyline', 'polygon',
        'path', 'rect', 'circle', 'ellipse'
    ]);

    const attributes = [
        'x', 'y', 'x1', 'y1', 'x2', 'y2',
        'width', 'height', 'rx', 'ry',
        'cx', 'cy', 'r', 'points', 'd',
        'transform'
    ];

    const temp = document.createElementNS(SVG_NS, 'svg');

    temp.setAttribute('width', vw);
    temp.setAttribute('height', vh);
    temp.setAttribute('viewBox', `${vx} ${vy} ${vw} ${vh}`);

    temp.style.cssText =
        'position:fixed;left:-100000px;top:0;' +
        'visibility:hidden;pointer-events:none;';

    const entries = [];

    function copyGeometry(source, parent, inherited) {
        const tag = source.localName;

        const colors = {
            stroke: source.style.stroke ||
                source.getAttribute('stroke') ||
                inherited.stroke,

            fill: source.style.fill ||
                source.getAttribute('fill') ||
                inherited.fill
        };

        if (source.getAttribute('display') === 'none' ||
            source.style.display === 'none')
            return;

        if (tag === 'g') {
            const group = document.createElementNS(
                SVG_NS, 'g'
            );

            if (source.hasAttribute('transform'))
                group.setAttribute('transform',
                    source.getAttribute('transform'));

            parent.appendChild(group);

            for (const child of source.children)
                copyGeometry(child, group, colors);

            return;
        }

        if (!geometry.has(tag))
            return;

        const element = document.createElementNS(
            SVG_NS, tag
        );

        for (const attr of attributes) {
            if (source.hasAttribute(attr))
                element.setAttribute(
                    attr, source.getAttribute(attr)
                );
        }

        parent.appendChild(element);

        entries.push({
            source,
            element,
            colors
        });
    }

    for (const child of root.children) {
        copyGeometry(child, temp, {
            stroke: root.style.stroke ||
                root.getAttribute('stroke') || 'none',
            fill: root.style.fill ||
                root.getAttribute('fill') || 'black'
        });
    }

    document.body.appendChild(temp);

    try {
        const inverse = temp.getCTM().inverse();

        for (const entry of entries) {
            const {source, element, colors} = entry;

            const color = colors.stroke !== 'none'
                ? colors.stroke
                : colors.fill;

            if (color === 'none')
                continue;

            let ink;

            // Prefer saved instrument assignments.
            if (source.hasAttribute('data-ink')) {
                ink = Number(source.getAttribute('data-ink'));
            }

            if (!Number.isInteger(ink) ||
                ink < 0 || ink >= brushes.length) {
                ink = nearestBrush(color);
            }

            const matrix = inverse.multiply(element.getCTM());

            function normalize(x, y) {
                const p = new DOMPoint(x, y)
                    .matrixTransform(matrix);

                return [
                    clamp((p.x - vx) / vw),
                    clamp((p.y - vy) / vh)
                ];
            }

            let points = [];

            if (element.localName === 'line') {

                // Retain exact endpoints.
                points = [
                    normalize(
                        element.x1.baseVal.value,
                        element.y1.baseVal.value
                    ),
                    normalize(
                        element.x2.baseVal.value,
                        element.y2.baseVal.value
                    )
                ];

            } else if (
                element.localName === 'polyline' ||
                element.localName === 'polygon'
            ) {

                // Retain the original vertices.
                for (let i = 0; i < element.points.numberOfItems; i++) {
                    const p = element.points.getItem(i);
                    points.push(normalize(p.x, p.y));
                }

                if (element.localName === 'polygon' &&
                    points.length)
                    points.push([...points[0]]);

            } else {

                // Convert curves into editable point arrays.
                const length = element.getTotalLength();

                if (!Number.isFinite(length))
                    continue;

                const count = Math.min(
                    2000,
                    Math.max(
                        16,
                        Math.ceil(
                            length / Math.max(vw, vh) * 1000
                        )
                    )
                );

                for (let i = 0; i <= count; i++) {
                    const p = element.getPointAtLength(
                        length * i / count
                    );

                    points.push(normalize(p.x, p.y));
                }
            }

            if (points.length)
                imported.push({ink, points});
        }

    } finally {
        temp.remove();
    }

    if (!imported.length)
        throw new Error('No supported SVG geometry found');

    finishArrow();

    if (pointer !== null)
        finish({pointerId: pointer});

    selectedStroke = null;
    drawing = null;

    // Replace the current composition.
    strokes = imported;

    // Restore the loop duration for our own SVG files.
    const duration = Number(
        root.getAttribute('data-duration')
    );

    if (Number.isInteger(duration) &&
        duration >= 1 && duration <= 32) {

        const oldPhase = phase();

        seconds = duration;

        $('duration').value = seconds;
        $('length').value = seconds + ' s';

        if (source)
            start(oldPhase);

        if (hardware.token)
            hardware.origin =
                performance.now() - oldPhase * seconds * 1000;
    }

    updateSound();
    render();
}

$('importSVG').onclick = () => {
    $('svgFile').click();
};

$('svgFile').onchange = async e => {
    const file = e.target.files[0];

    if (!file)
        return;

    try {
        $('error').textContent = '';

        if (strokes.length &&
            !confirm('Replace the current score?'))
            return;

        const text = await file.text();

        importSVG(text);

    } catch (err) {
        $('error').textContent =
            'SVG import failed: ' + err.message;

    } finally {
        e.target.value = '';
    }
};
