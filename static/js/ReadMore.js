/**
 * ReadMore - shortens long story text on the public donor page behind a "Read more" / "Hide" button.
 * The limit for each block is the --limit value in donor_page.css. Without this script all text shows,
 * which is also what the patient sees when reviewing the page (the review screen does not load it).
 */
(function () {
    const labels = document.currentScript.dataset;
    const MIN_HIDDEN_PX = 70;  // do not hide text just to save a line or two

    document.querySelectorAll('[data-read-more]').forEach((block, index) => {
        let isOpen = false;
        block.id = block.id || `read-more-${index + 1}`;

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'donor-more-btn';
        button.setAttribute('aria-controls', block.id);
        block.after(button);

        const update = () => {
            const limit = parseInt(getComputedStyle(block).getPropertyValue('--limit'), 10);
            block.classList.add('is-collapsed');  // always measure the closed layout; open text wraps under the photo
            const isLong = block.scrollHeight > limit + MIN_HIDDEN_PX;
            block.classList.toggle('is-collapsed', isLong && !isOpen);
            button.hidden = !isLong;
            button.textContent = isOpen ? labels.less : labels.more;
            button.setAttribute('aria-expanded', String(isOpen));
        };

        button.addEventListener('click', () => {
            isOpen = !isOpen;
            update();
            // After hiding a long text, bring the reader back to where it starts.
            if (!isOpen && block.getBoundingClientRect().top < 0) block.scrollIntoView({ block: 'center' });
        });
        window.addEventListener('resize', update);
        window.addEventListener('load', update);  // text height changes once the web font arrives
        update();
    });
})();
