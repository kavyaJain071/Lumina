# Model license register

| Model | Use in Lumina | License and source |
| --- | --- | --- |
| SDXL Inpainting 0.1 | Local Smart Remove Quality checkpoint | CreativeML Open RAIL++-M. [Model and terms](https://huggingface.co/diffusers/stable-diffusion-xl-1.0-inpainting-0.1) |
| SDXL Base 1.0 | Image-to-image restyle checkpoint | CreativeML Open RAIL++-M. [Model and terms](https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0) |
| LCM-LoRA SDXL | Few-step SDXL inpainting and image-to-image adapter | Open RAIL++. [Adapter and terms](https://huggingface.co/latent-consistency/lcm-lora-sdxl) |
| Grounding DINO tiny | Finds things in the photo by name | Apache-2.0. [Model](https://huggingface.co/IDEA-Research/grounding-dino-tiny) |
| Segment Anything ViT-B | Outlines found or tapped objects | Apache-2.0. [Model](https://huggingface.co/facebook/sam-vit-base) |
| Big-LaMa | Local object removal | Apache-2.0. [Source](https://github.com/advimman/lama), loaded with [simple-lama-inpainting](https://github.com/enesmsahin/simple-lama-inpainting) |
| Qwen2.5-1.5B-Instruct | Reads requests the rules can't (off by default) | Apache-2.0. [Model](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) |

## Tools

| Tool | Use in Lumina | License and source |
| --- | --- | --- |
| cloudflared | Temporary address for the optional GPU notebook | Apache-2.0. [Source](https://github.com/cloudflare/cloudflared) |

Cloud providers configured in `.env.example` are off by default and are governed by their own terms.

## Sample photos

From Wikimedia Commons, in `frontend/public/samples/`.

| File | Source | License |
| --- | --- | --- |
| desk.jpg | [Laptop and lamp on table (Unsplash).jpg](https://commons.wikimedia.org/wiki/File:Laptop_and_lamp_on_table_%28Unsplash%29.jpg) | CC0 |
| beach.jpg | [Couple sitting watching sunset (Unsplash).jpg](https://commons.wikimedia.org/wiki/File:Couple_sitting_watching_sunset_%28Unsplash%29.jpg) | CC0 |
| lake.jpg | [Lake Mountain Landscape.jpg](https://commons.wikimedia.org/wiki/File:Lake_Mountain_Landscape.jpg) | CC0 |
