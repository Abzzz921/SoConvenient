# Asset and licence manifest

Everything visual in SoConvenient is either original to this project or openly licensed for commercial use. Nothing was purchased.

| Asset | Where | Source | Licence |
| --- | --- | --- | --- |
| SoConvenient logo mark and wordmark | `app/components/icons.tsx` (`LogoMark`, `Logo`), `public/favicon.svg`, `public/icon-maskable.svg` | Original, drawn for this project | Owned by SoConvenient |
| Interface and category icons | `app/components/icons.tsx` | Original glyphs on a 24px grid | Owned by SoConvenient |
| Inter (variable font) | npm package `@fontsource-variable/inter`, self-hosted in the build | Rasmus Andersson, packaged by Fontsource | SIL Open Font License 1.1 (free for commercial use; keep the licence with any redistribution of the font files) |
| Category and shopping photographs | `public/img/*.webp` (listed below) | Unsplash | [Unsplash License](https://unsplash.com/license): free for commercial use, no permission or attribution required. Credits are recorded here anyway. |

## Photographs

Each photograph is stored twice in `public/img/`: `<name>.webp` (1400×1050) and `<name>-s.webp` (700×525), both cropped to 4:3 from the original. None is from Unsplash+ (the paid collection). They were chosen to show work, tools and places rather than identifiable people or brand marks, and they illustrate a category: they do not depict SoConvenient providers, customers or completed jobs.

| File name | Used for | Photographer | Original |
| --- | --- | --- | --- |
| `trades-repairs` | Trades and repairs | Austin Ramsey | https://unsplash.com/photos/1SZsZjtCUBI |
| `home-maintenance` | Home maintenance and assembly | Sleepline | https://unsplash.com/photos/nvY2UmZI_Vg |
| `cleaning` | Cleaning | Precious Plastic Melbourne | https://unsplash.com/photos/n5qirFAe6rQ |
| `personal-shopping` | Personal shopping | Priscilla Du Preez | https://unsplash.com/photos/DqJMxq5ZDqA |
| `delivery-courier` | Delivery and courier | Maarten van den Heuvel | https://unsplash.com/photos/KSQgzzn3dW0 |
| `removals-transport` | Removals and transport | Dina Badamshina | https://unsplash.com/photos/j7vbBmTHmjY |
| `automotive` | Automotive | Vitali Adutskevich | https://unsplash.com/photos/gAm_dPRQqvQ |
| `beauty-personal-care` | Beauty and personal care | Giorgio Trovato | https://unsplash.com/photos/wSpkThmoZQc |
| `gardening` | Gardening | Margarita Shtyfura | https://unsplash.com/photos/ko79z5L-too |
| `pet-services` | Pet services | Andriyko Podilnyk | https://unsplash.com/photos/VehdYPKnX8Y |
| `technology-it` | Technology and IT | Revendo | https://unsplash.com/photos/7x0dGJqbfgk |
| `professional-services` | Professional services | Dimitri Karastelev | https://unsplash.com/photos/ZH4FUYiaczY |
| `education-tutoring` | Education and tutoring | Debby Hudson | https://unsplash.com/photos/asviIGR3CPE |
| `events` | Events | Wedding Dreamz | https://unsplash.com/photos/pqkn1uIS6jY |
| `health-fitness` | Health and fitness | Junseong Lee | https://unsplash.com/photos/AX8cf6mkCzw |
| `business-services` | Business services | Rodeo Project Management Software | https://unsplash.com/photos/ONe-snuCaqQ |
| `care-assistance` | Care and assistance | Sincerely Media | https://unsplash.com/photos/ohMu8-iQfmY |
| `food-drink` | Food and drink | Fabrizio Magoni | https://unsplash.com/photos/boaDpmC-_Xo |
| `urgent-services` | Urgent services | Ries Bosch | https://unsplash.com/photos/5Dp7XJxILTk |
| `waste-recycling` | Waste and recycling | Pawel Czerwinski | https://unsplash.com/photos/RkIsyD_AVvc |
| `security` | Security | Miłosz Klinowski | https://unsplash.com/photos/BW0d0IllW8E |
| `digital-services` | Digital services | Faizur Rehman | https://unsplash.com/photos/pHPzdEHN6Os |
| `shopping` | Shopping and delivery (home page) | Hans Ott | https://unsplash.com/photos/h6BcM-NZecU |

A category photograph is matched by the category's slug (`app/components/art.tsx`). A category added later in the admin dashboard has no photograph until a licensed one is added here and to that list; until then it shows its icon.

## Not included, by design
- No retailer logos and no product photographs. Retailer names appear as plain text only and no partnership is implied.
- Catalogue images are uploaded by SoConvenient staff through the admin dashboard. Only upload images you created or have permission to use, and record the source in the product's "price source" notes. A product without a lawful photograph is shown without one.
- Listing and profile photos are uploaded by providers, who confirm they have the right to use them.
- No AI-generated imagery, testimonials, ratings or statistics.

## Colour and type
- Black `#000`, charcoal `#1d1d1f`, greys `#424245` / `#6e6e73`, wash `#f5f5f7`, white. No brand hue; green, amber and red appear only as status colours.
- San Francisco on Apple devices (system font), Inter everywhere else. Design tokens live at the top of `app/app.css`.
