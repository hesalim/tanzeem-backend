import CreativeAtelierTemplate from "../../public-site/CreativeAtelierTemplate";

type AudacitySiteProps = {
  data: {
    business: {
      id: number;
      name: string;
      phone: string | null;
    };

    site: {
      slug: string;
      templateKey: string;
      heroTitle: string | null;
      heroSubtitle: string | null;
      aboutTitle: string | null;
      aboutText: string | null;
      logoUrl: string | null;
      coverImageUrl: string | null;
      instagramUrl: string | null;
      facebookUrl: string | null;
      address: string | null;
    };

    services: {
      id: number;
      name: string;
      description: string | null;
      duration_minutes: number;
      price: string;
    }[];

    staff: {
      id: number;
      first_name: string;
      last_name: string | null;
      photo_url: string | null;
    }[];

    gallery: {
      id: number;
      image_url: string;
      sort_order: number;
    }[];
  };
};

export default function AudacitySite({ data }: AudacitySiteProps) {
  return <CreativeAtelierTemplate data={data} />;
}
