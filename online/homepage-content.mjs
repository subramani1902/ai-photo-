// Public portfolio content only. Never point these images at a private gallery.
// Replace sample files and set sample:false when adding approved studio work.
export const studio = Object.freeze({
  name: "SM Photography",
  location: "Chennai",
  instagram: "https://www.instagram.com/sm_photography_co/",
  instagramHandle: "@sm_photography_co",
  phone: "+919840108540",
  phoneLabel: "+91 98401 08540",
});

export const portfolio = Object.freeze([
  {
    "id": "celebration",
    "category": "celebrations",
    "label": "Celebrations",
    "image": "./assets/home/published/c40709669cbd4ef783243f367ba0ce1a.webp",
    "sample": false,
    "title": "Traditions, beautifully remembered",
    "alt": "Portrait in a blue silk saree with flower garlands, photographed by SM Photography",
    "position": "50% 35%",
    "instagramUrl": "https://www.instagram.com/p/De1KYdWD7Kj/"
  },
  {
    "id": "bride",
    "category": "portraits",
    "label": "Portraits",
    "image": "./assets/home/published/066684f544cb4568ad4b3c81ae2a4317.webp",
    "sample": false,
    "title": "A quiet moment",
    "alt": "Traditional outdoor portrait in a yellow saree, framed by green leaves",
    "position": "50% 30%",
    "instagramUrl": "https://www.instagram.com/reel/DbdDOvaP2Ky/"
  },
  {
    "id": "wedding",
    "category": "portraits",
    "label": "Traditional portraits",
    "image": "./assets/home/published/5d3f46172fc840c1bd3d9e8ba779622e.webp",
    "sample": false,
    "title": "Tradition in every frame",
    "alt": "SM Photography collage of outdoor portraits in a yellow saree",
    "position": "50% 50%",
    "instagramUrl": "https://www.instagram.com/p/DbsqqWajxuY/"
  },
  {
    "id": "together",
    "category": "celebrations",
    "label": "Family celebrations",
    "image": "./assets/home/published/39f67e1d9ca14e6ab28807fd1dc2bcde.webp",
    "sample": false,
    "title": "Family milestones",
    "alt": "Purple floral family-celebration announcement featuring a traditional portrait",
    "position": "50% 50%",
    "instagramUrl": "https://www.instagram.com/p/DctsOi3PlCY/"
  }
]);

export function validatePublishedPortfolio(value) {
  if (value?.schema_version !== 1 || !Array.isArray(value.photos) || value.photos.length !== portfolio.length) throw new Error("Invalid portfolio.");
  return portfolio.map(original => {
    const photo = value.photos.find(item => item?.id === original.id);
    if (!photo || typeof photo.sample !== "boolean" || !["weddings", "pre-weddings", "celebrations", "portraits"].includes(photo.category)
      || typeof photo.label !== "string" || !photo.label.trim() || photo.label.length > 80
      || typeof photo.image !== "string" || !/^\.\/assets\/home\/(?:sample-[a-z]+|published\/[a-f0-9]{32})\.webp$/.test(photo.image)
      || !["title", "alt", "position"].every(key => typeof photo[key] === "string")
      || !photo.title.trim() || photo.title.length > 100 || !photo.alt.trim() || photo.alt.length > 250
      || !/^\d{1,3}% \d{1,3}%$/.test(photo.position) || photo.position.split(" ").some(part => Number(part.slice(0, -1)) > 100)) throw new Error("Invalid portfolio.");
    let instagramUrl;
    if (photo.instagramUrl) {
      const url = new URL(photo.instagramUrl);
      if (url.protocol !== "https:" || !["instagram.com", "www.instagram.com"].includes(url.hostname) || url.username || url.password) throw new Error("Invalid Instagram link.");
      instagramUrl = url.href;
    }
    return { id: original.id, category: photo.category, label: photo.label, title: photo.title,
      alt: photo.alt, image: photo.image, position: photo.position, sample: photo.sample, ...(instagramUrl ? { instagramUrl } : {}) };
  });
}

export async function loadPublishedPortfolio(request = fetch) {
  try {
    const response = await request("./homepage-portfolio.json", { cache: "no-cache", signal: AbortSignal.timeout(6000) });
    if (!response.ok) return portfolio;
    return validatePublishedPortfolio(await response.json());
  } catch { return portfolio; }
}
