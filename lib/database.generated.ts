export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  onzio: {
    Tables: {
      about_page_content: {
        Row: {
          closing_cta_href: string
          closing_cta_label: string
          closing_text: string
          club_id: string
          feature_image_asset_id: string | null
          feature_image_url: string
          hero_title: string
          story_paragraphs: Json
          updated_at: string
          values: Json
          values_heading: string
        }
        Insert: {
          closing_cta_href?: string
          closing_cta_label?: string
          closing_text?: string
          club_id: string
          feature_image_asset_id?: string | null
          feature_image_url?: string
          hero_title?: string
          story_paragraphs?: Json
          updated_at?: string
          values?: Json
          values_heading?: string
        }
        Update: {
          closing_cta_href?: string
          closing_cta_label?: string
          closing_text?: string
          club_id?: string
          feature_image_asset_id?: string | null
          feature_image_url?: string
          hero_title?: string
          story_paragraphs?: Json
          updated_at?: string
          values?: Json
          values_heading?: string
        }
        Relationships: [
          {
            foreignKeyName: "about_page_content_club_id_feature_image_asset_id_fkey"
            columns: ["club_id", "feature_image_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "about_page_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_events: {
        Row: {
          actor_type: string
          actor_user_id: string | null
          club_id: string | null
          created_at: string
          id: number
          operation: string
          payload: Json
          request_id: string | null
          resource_id: string | null
          resource_type: string
        }
        Insert: {
          actor_type?: string
          actor_user_id?: string | null
          club_id?: string | null
          created_at?: string
          id?: never
          operation: string
          payload?: Json
          request_id?: string | null
          resource_id?: string | null
          resource_type: string
        }
        Update: {
          actor_type?: string
          actor_user_id?: string | null
          club_id?: string | null
          created_at?: string
          id?: never
          operation?: string
          payload?: Json
          request_id?: string | null
          resource_id?: string | null
          resource_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_events_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      behind_the_rose_section: {
        Row: {
          caption: string
          club_id: string
          description: string
          eyebrow: string
          title: string
          updated_at: string
          video_title: string
          video_url: string
          visible: boolean
        }
        Insert: {
          caption?: string
          club_id: string
          description?: string
          eyebrow?: string
          title?: string
          updated_at?: string
          video_title?: string
          video_url?: string
          visible?: boolean
        }
        Update: {
          caption?: string
          club_id?: string
          description?: string
          eyebrow?: string
          title?: string
          updated_at?: string
          video_title?: string
          video_url?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "behind_the_rose_section_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_chick_fil_a_content: {
        Row: {
          background_media_asset_id: string | null
          club_id: string
          content: Json
          drive_thru_media_asset_id: string | null
          enjoy_game_media_asset_id: string | null
          free_ticket_media_asset_id: string | null
          map_media_asset_id: string | null
          meal_pass_media_asset_id: string | null
          partner_media_asset_id: string | null
          restaurant_media_asset_id: string | null
          revision: number
          updated_at: string
        }
        Insert: {
          background_media_asset_id?: string | null
          club_id: string
          content: Json
          drive_thru_media_asset_id?: string | null
          enjoy_game_media_asset_id?: string | null
          free_ticket_media_asset_id?: string | null
          map_media_asset_id?: string | null
          meal_pass_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          restaurant_media_asset_id?: string | null
          revision?: number
          updated_at?: string
        }
        Update: {
          background_media_asset_id?: string | null
          club_id?: string
          content?: Json
          drive_thru_media_asset_id?: string | null
          enjoy_game_media_asset_id?: string | null
          free_ticket_media_asset_id?: string | null
          map_media_asset_id?: string | null
          meal_pass_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          restaurant_media_asset_id?: string | null
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_background_media_ass_fkey"
            columns: ["club_id", "background_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_drive_thru_media_ass_fkey"
            columns: ["club_id", "drive_thru_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_enjoy_game_media_ass_fkey"
            columns: ["club_id", "enjoy_game_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_free_ticket_media_as_fkey"
            columns: ["club_id", "free_ticket_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_map_media_asset_id_fkey"
            columns: ["club_id", "map_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_meal_pass_media_asse_fkey"
            columns: ["club_id", "meal_pass_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_partner_media_asset__fkey"
            columns: ["club_id", "partner_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_chick_fil_a_content_club_id_restaurant_media_ass_fkey"
            columns: ["club_id", "restaurant_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      cinematic_contact_content: {
        Row: {
          club_id: string
          content: Json
          revision: number
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          revision?: number
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_contact_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_injury_entries: {
        Row: {
          club_id: string
          id: string
          injury: string
          note: string
          player_id: string
          sort_order: number
          timeline: string
        }
        Insert: {
          club_id: string
          id: string
          injury: string
          note?: string
          player_id: string
          sort_order: number
          timeline: string
        }
        Update: {
          club_id?: string
          id?: string
          injury?: string
          note?: string
          player_id?: string
          sort_order?: number
          timeline?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_injury_entries_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "cinematic_injury_report_content"
            referencedColumns: ["club_id"]
          },
          {
            foreignKeyName: "cinematic_injury_entries_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: true
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      cinematic_injury_report_content: {
        Row: {
          band_media_asset_id: string | null
          club_id: string
          content: Json
          presenter_logo_media_asset_id: string | null
          revision: number
          updated_at: string
        }
        Insert: {
          band_media_asset_id?: string | null
          club_id: string
          content: Json
          presenter_logo_media_asset_id?: string | null
          revision?: number
          updated_at?: string
        }
        Update: {
          band_media_asset_id?: string | null
          club_id?: string
          content?: Json
          presenter_logo_media_asset_id?: string | null
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_injury_report_conte_club_id_presenter_logo_media_fkey"
            columns: ["club_id", "presenter_logo_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_injury_report_conten_club_id_band_media_asset_id_fkey"
            columns: ["club_id", "band_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_injury_report_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_news_articles: {
        Row: {
          club_id: string
          content: Json
          cover_media_asset_id: string | null
          created_at: string
          id: string
          published_at: string
          removed_at: string | null
          revision: number
          slug: string
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          cover_media_asset_id?: string | null
          created_at?: string
          id?: string
          published_at: string
          removed_at?: string | null
          revision?: number
          slug: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          cover_media_asset_id?: string | null
          created_at?: string
          id?: string
          published_at?: string
          removed_at?: string | null
          revision?: number
          slug?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_news_articles_club_id_cover_media_asset_id_fkey"
            columns: ["club_id", "cover_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_news_articles_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_partners: {
        Row: {
          club_id: string
          id: string
          logo_media_asset_id: string | null
          logo_tone: string
          name: string
          role: string
          sort_order: number
        }
        Insert: {
          club_id: string
          id: string
          logo_media_asset_id?: string | null
          logo_tone?: string
          name: string
          role?: string
          sort_order: number
        }
        Update: {
          club_id?: string
          id?: string
          logo_media_asset_id?: string | null
          logo_tone?: string
          name?: string
          role?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_partners_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "cinematic_partners_content"
            referencedColumns: ["club_id"]
          },
          {
            foreignKeyName: "cinematic_partners_club_id_logo_media_asset_id_fkey"
            columns: ["club_id", "logo_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      cinematic_partners_content: {
        Row: {
          club_id: string
          content: Json
          revision: number
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          revision?: number
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_partners_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_policy_content: {
        Row: {
          club_id: string
          content: Json
          revision: number
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          revision?: number
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_policy_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_robinson_content: {
        Row: {
          bus_media_asset_id: string | null
          club_id: string
          content: Json
          lockers_media_asset_id: string | null
          meal_pass_media_asset_id: string | null
          partner_media_asset_id: string | null
          revision: number
          route_map_media_asset_id: string | null
          seating_media_asset_id: string | null
          step_1_media_asset_id: string | null
          step_2_media_asset_id: string | null
          step_3_media_asset_id: string | null
          updated_at: string
        }
        Insert: {
          bus_media_asset_id?: string | null
          club_id: string
          content: Json
          lockers_media_asset_id?: string | null
          meal_pass_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          revision?: number
          route_map_media_asset_id?: string | null
          seating_media_asset_id?: string | null
          step_1_media_asset_id?: string | null
          step_2_media_asset_id?: string | null
          step_3_media_asset_id?: string | null
          updated_at?: string
        }
        Update: {
          bus_media_asset_id?: string | null
          club_id?: string
          content?: Json
          lockers_media_asset_id?: string | null
          meal_pass_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          revision?: number
          route_map_media_asset_id?: string | null
          seating_media_asset_id?: string | null
          step_1_media_asset_id?: string | null
          step_2_media_asset_id?: string | null
          step_3_media_asset_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_robinson_content_club_id_bus_media_asset_id_fkey"
            columns: ["club_id", "bus_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_lockers_media_asset_id_fkey"
            columns: ["club_id", "lockers_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_meal_pass_media_asset_i_fkey"
            columns: ["club_id", "meal_pass_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_partner_media_asset_id_fkey"
            columns: ["club_id", "partner_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_route_map_media_asset_i_fkey"
            columns: ["club_id", "route_map_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_seating_media_asset_id_fkey"
            columns: ["club_id", "seating_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_step_1_media_asset_id_fkey"
            columns: ["club_id", "step_1_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_step_2_media_asset_id_fkey"
            columns: ["club_id", "step_2_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_robinson_content_club_id_step_3_media_asset_id_fkey"
            columns: ["club_id", "step_3_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      cinematic_shop_content: {
        Row: {
          club_id: string
          content: Json
          detail_1_media_asset_id: string | null
          detail_2_media_asset_id: string | null
          detail_3_media_asset_id: string | null
          detail_4_media_asset_id: string | null
          detail_5_media_asset_id: string | null
          detail_6_media_asset_id: string | null
          map_media_asset_id: string | null
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          detail_1_media_asset_id?: string | null
          detail_2_media_asset_id?: string | null
          detail_3_media_asset_id?: string | null
          detail_4_media_asset_id?: string | null
          detail_5_media_asset_id?: string | null
          detail_6_media_asset_id?: string | null
          map_media_asset_id?: string | null
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          detail_1_media_asset_id?: string | null
          detail_2_media_asset_id?: string | null
          detail_3_media_asset_id?: string | null
          detail_4_media_asset_id?: string | null
          detail_5_media_asset_id?: string | null
          detail_6_media_asset_id?: string | null
          map_media_asset_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_shop_content_club_id_detail_1_media_asset_id_fkey"
            columns: ["club_id", "detail_1_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_detail_2_media_asset_id_fkey"
            columns: ["club_id", "detail_2_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_detail_3_media_asset_id_fkey"
            columns: ["club_id", "detail_3_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_detail_4_media_asset_id_fkey"
            columns: ["club_id", "detail_4_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_detail_5_media_asset_id_fkey"
            columns: ["club_id", "detail_5_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_detail_6_media_asset_id_fkey"
            columns: ["club_id", "detail_6_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cinematic_shop_content_club_id_map_media_asset_id_fkey"
            columns: ["club_id", "map_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      cinematic_stadium_content: {
        Row: {
          bus_media_asset_id: string | null
          club_id: string
          content: Json
          map_media_asset_id: string | null
          partner_media_asset_id: string | null
          revision: number
          updated_at: string
        }
        Insert: {
          bus_media_asset_id?: string | null
          club_id: string
          content: Json
          map_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          revision?: number
          updated_at?: string
        }
        Update: {
          bus_media_asset_id?: string | null
          club_id?: string
          content?: Json
          map_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_stadium_content_club_id_bus_media_asset_id_fkey"
            columns: ["club_id", "bus_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_stadium_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cinematic_stadium_content_club_id_map_media_asset_id_fkey"
            columns: ["club_id", "map_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_stadium_content_club_id_partner_media_asset_id_fkey"
            columns: ["club_id", "partner_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      cinematic_ticket_page_images: {
        Row: {
          club_id: string
          media_asset_id: string
          page: string
          slot: string
        }
        Insert: {
          club_id: string
          media_asset_id: string
          page: string
          slot: string
        }
        Update: {
          club_id?: string
          media_asset_id?: string
          page?: string
          slot?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_ticket_page_images_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_ticket_page_images_club_id_page_fkey"
            columns: ["club_id", "page"]
            isOneToOne: false
            referencedRelation: "cinematic_ticket_pages"
            referencedColumns: ["club_id", "page"]
          },
        ]
      }
      cinematic_ticket_pages: {
        Row: {
          club_id: string
          content: Json
          page: string
          revision: number
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          page: string
          revision?: number
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          page?: string
          revision?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_ticket_pages_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      cinematic_tickets_content: {
        Row: {
          banner_media_asset_id: string | null
          bus_media_asset_id: string | null
          card_media_asset_id: string | null
          club_id: string
          content: Json
          map_media_asset_id: string | null
          partner_media_asset_id: string | null
          raffle_media_asset_id: string | null
          revision: number
          seat_media_asset_id: string | null
          updated_at: string
        }
        Insert: {
          banner_media_asset_id?: string | null
          bus_media_asset_id?: string | null
          card_media_asset_id?: string | null
          club_id: string
          content: Json
          map_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          raffle_media_asset_id?: string | null
          revision?: number
          seat_media_asset_id?: string | null
          updated_at?: string
        }
        Update: {
          banner_media_asset_id?: string | null
          bus_media_asset_id?: string | null
          card_media_asset_id?: string | null
          club_id?: string
          content?: Json
          map_media_asset_id?: string | null
          partner_media_asset_id?: string | null
          raffle_media_asset_id?: string | null
          revision?: number
          seat_media_asset_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cinematic_tickets_content_club_id_banner_media_asset_id_fkey"
            columns: ["club_id", "banner_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_bus_media_asset_id_fkey"
            columns: ["club_id", "bus_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_card_media_asset_id_fkey"
            columns: ["club_id", "card_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_map_media_asset_id_fkey"
            columns: ["club_id", "map_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_partner_media_asset_id_fkey"
            columns: ["club_id", "partner_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_raffle_media_asset_id_fkey"
            columns: ["club_id", "raffle_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "cinematic_tickets_content_club_id_seat_media_asset_id_fkey"
            columns: ["club_id", "seat_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      club_domains: {
        Row: {
          active: boolean
          club_id: string
          created_at: string
          environment: string
          hostname: string
          id: string
          is_primary: boolean
          updated_at: string
          verified_at: string | null
        }
        Insert: {
          active?: boolean
          club_id: string
          created_at?: string
          environment: string
          hostname: string
          id?: string
          is_primary?: boolean
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          active?: boolean
          club_id?: string
          created_at?: string
          environment?: string
          hostname?: string
          id?: string
          is_primary?: boolean
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "club_domains_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      club_exports: {
        Row: {
          checksum_sha256: string
          club_id: string
          club_slug: string
          created_at: string
          created_by: string
          id: string
          object_count: number
          purged_at: string | null
          row_count: number
          status: string
          storage_reference: string
        }
        Insert: {
          checksum_sha256: string
          club_id: string
          club_slug: string
          created_at?: string
          created_by: string
          id: string
          object_count: number
          purged_at?: string | null
          row_count: number
          status?: string
          storage_reference: string
        }
        Update: {
          checksum_sha256?: string
          club_id?: string
          club_slug?: string
          created_at?: string
          created_by?: string
          id?: string
          object_count?: number
          purged_at?: string | null
          row_count?: number
          status?: string
          storage_reference?: string
        }
        Relationships: []
      }
      club_identity: {
        Row: {
          city: string
          club_id: string
          contact_address: string
          created_at: string
          division: string
          founded_year: number
          highlights: Json
          identity_heading_em: string
          identity_heading_top: string
          initials: string
          league: string
          mission: string
          short_name: string
          slideshow_heading_em: string
          slideshow_heading_top: string
          state: string
          story_heading_em: string
          story_heading_top: string
          time_zone: string
          updated_at: string
          venue: string
        }
        Insert: {
          city?: string
          club_id: string
          contact_address?: string
          created_at?: string
          division?: string
          founded_year: number
          highlights?: Json
          identity_heading_em?: string
          identity_heading_top?: string
          initials: string
          league?: string
          mission?: string
          short_name: string
          slideshow_heading_em?: string
          slideshow_heading_top?: string
          state?: string
          story_heading_em?: string
          story_heading_top?: string
          time_zone?: string
          updated_at?: string
          venue?: string
        }
        Update: {
          city?: string
          club_id?: string
          contact_address?: string
          created_at?: string
          division?: string
          founded_year?: number
          highlights?: Json
          identity_heading_em?: string
          identity_heading_top?: string
          initials?: string
          league?: string
          mission?: string
          short_name?: string
          slideshow_heading_em?: string
          slideshow_heading_top?: string
          state?: string
          story_heading_em?: string
          story_heading_top?: string
          time_zone?: string
          updated_at?: string
          venue?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_identity_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      club_logo_page_content: {
        Row: {
          annotated_image_asset_id: string | null
          annotated_image_url: string
          club_id: string
          color_cards: Json
          features: Json
          map_image_asset_id: string | null
          map_image_url: string
          updated_at: string
        }
        Insert: {
          annotated_image_asset_id?: string | null
          annotated_image_url?: string
          club_id: string
          color_cards?: Json
          features?: Json
          map_image_asset_id?: string | null
          map_image_url?: string
          updated_at?: string
        }
        Update: {
          annotated_image_asset_id?: string | null
          annotated_image_url?: string
          club_id?: string
          color_cards?: Json
          features?: Json
          map_image_asset_id?: string | null
          map_image_url?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_logo_page_content_club_id_annotated_image_asset_id_fkey"
            columns: ["club_id", "annotated_image_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "club_logo_page_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "club_logo_page_content_club_id_map_image_asset_id_fkey"
            columns: ["club_id", "map_image_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      club_members: {
        Row: {
          club_id: string
          created_at: string
          display_name: string | null
          removed_at: string | null
          role: string
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          club_id: string
          created_at?: string
          display_name?: string | null
          removed_at?: string | null
          role: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          club_id?: string
          created_at?: string
          display_name?: string | null
          removed_at?: string | null
          role?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_members_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      club_payment_methods: {
        Row: {
          club_id: string
          created_at: string
          enabled: boolean
          id: string
          instructions: string | null
          kind: string
          label: string
          link_url: string | null
          position: number
          provider: string | null
          updated_at: string
        }
        Insert: {
          club_id: string
          created_at?: string
          enabled?: boolean
          id?: string
          instructions?: string | null
          kind: string
          label: string
          link_url?: string | null
          position?: number
          provider?: string | null
          updated_at?: string
        }
        Update: {
          club_id?: string
          created_at?: string
          enabled?: boolean
          id?: string
          instructions?: string | null
          kind?: string
          label?: string
          link_url?: string | null
          position?: number
          provider?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_payment_methods_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      club_stripe_connect: {
        Row: {
          charges_enabled: boolean
          club_id: string
          created_at: string
          details_submitted: boolean
          environment: string
          payouts_enabled: boolean
          stripe_account_id: string
          updated_at: string
        }
        Insert: {
          charges_enabled?: boolean
          club_id: string
          created_at?: string
          details_submitted?: boolean
          environment: string
          payouts_enabled?: boolean
          stripe_account_id: string
          updated_at?: string
        }
        Update: {
          charges_enabled?: boolean
          club_id?: string
          created_at?: string
          details_submitted?: boolean
          environment?: string
          payouts_enabled?: boolean
          stripe_account_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_stripe_connect_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      club_subscriptions: {
        Row: {
          cancel_at_period_end: boolean
          club_id: string
          created_at: string
          grace_ends_at: string | null
          last_applied_stripe_event_created_at: string | null
          last_applied_stripe_event_id: string | null
          paid_through: string | null
          price_id: string | null
          status: string | null
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          tier: string | null
          updated_at: string
        }
        Insert: {
          cancel_at_period_end?: boolean
          club_id: string
          created_at?: string
          grace_ends_at?: string | null
          last_applied_stripe_event_created_at?: string | null
          last_applied_stripe_event_id?: string | null
          paid_through?: string | null
          price_id?: string | null
          status?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          tier?: string | null
          updated_at?: string
        }
        Update: {
          cancel_at_period_end?: boolean
          club_id?: string
          created_at?: string
          grace_ends_at?: string | null
          last_applied_stripe_event_created_at?: string | null
          last_applied_stripe_event_id?: string | null
          paid_through?: string | null
          price_id?: string | null
          status?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          tier?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_subscriptions_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      clubs: {
        Row: {
          accent_color: string | null
          admin_flags: Json
          admin_portal: string
          archived_at: string | null
          created_at: string
          id: string
          kind: string
          lifecycle: string
          name: string
          primary_color: string | null
          public_access: string
          public_page_visibility: Json
          secondary_color: string | null
          slug: string
          store_enabled: boolean
          stripe_price_id: string | null
          tier: string
          time_zone: string
          time_zone_set_at: string | null
          updated_at: string
        }
        Insert: {
          accent_color?: string | null
          admin_flags?: Json
          admin_portal?: string
          archived_at?: string | null
          created_at?: string
          id?: string
          kind?: string
          lifecycle?: string
          name: string
          primary_color?: string | null
          public_access?: string
          public_page_visibility?: Json
          secondary_color?: string | null
          slug: string
          store_enabled?: boolean
          stripe_price_id?: string | null
          tier?: string
          time_zone?: string
          time_zone_set_at?: string | null
          updated_at?: string
        }
        Update: {
          accent_color?: string | null
          admin_flags?: Json
          admin_portal?: string
          archived_at?: string | null
          created_at?: string
          id?: string
          kind?: string
          lifecycle?: string
          name?: string
          primary_color?: string | null
          public_access?: string
          public_page_visibility?: Json
          secondary_color?: string | null
          slug?: string
          store_enabled?: boolean
          stripe_price_id?: string | null
          tier?: string
          time_zone?: string
          time_zone_set_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      contact_page_content: {
        Row: {
          club_id: string
          eyebrow: string
          headline: string
          hero_media_asset_id: string | null
          intro: string
          updated_at: string
        }
        Insert: {
          club_id: string
          eyebrow?: string
          headline?: string
          hero_media_asset_id?: string | null
          intro?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          eyebrow?: string
          headline?: string
          hero_media_asset_id?: string | null
          intro?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "contact_page_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contact_page_content_club_id_hero_media_asset_id_fkey"
            columns: ["club_id", "hero_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      contact_profile: {
        Row: {
          club_id: string
          hours: string
          public_email: string
          public_phone: string
          service_area: string
          updated_at: string
        }
        Insert: {
          club_id: string
          hours?: string
          public_email?: string
          public_phone?: string
          service_area?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          hours?: string
          public_email?: string
          public_phone?: string
          service_area?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "contact_profile_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      email_delivery_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          occurred_at: string
          payload_digest: string
          provider_email_id: string
        }
        Insert: {
          created_at?: string
          event_type: string
          id: string
          occurred_at: string
          payload_digest: string
          provider_email_id: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          occurred_at?: string
          payload_digest?: string
          provider_email_id?: string
        }
        Relationships: []
      }
      form_fields: {
        Row: {
          club_id: string
          created_at: string
          field_key: string
          field_type: string
          form_id: string
          id: string
          is_core: boolean
          label: string
          options: Json
          participant_scope: string
          position: number
          required: boolean
          updated_at: string
        }
        Insert: {
          club_id: string
          created_at?: string
          field_key: string
          field_type: string
          form_id: string
          id?: string
          is_core?: boolean
          label: string
          options?: Json
          participant_scope?: string
          position?: number
          required?: boolean
          updated_at?: string
        }
        Update: {
          club_id?: string
          created_at?: string
          field_key?: string
          field_type?: string
          form_id?: string
          id?: string
          is_core?: boolean
          label?: string
          options?: Json
          participant_scope?: string
          position?: number
          required?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "form_fields_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "form_fields_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      form_payment_methods: {
        Row: {
          club_id: string
          form_id: string
          method_id: string
        }
        Insert: {
          club_id: string
          form_id: string
          method_id: string
        }
        Update: {
          club_id?: string
          form_id?: string
          method_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "form_payment_methods_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "form_payment_methods_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "form_payment_methods_club_id_method_id_fkey"
            columns: ["club_id", "method_id"]
            isOneToOne: false
            referencedRelation: "club_payment_methods"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      form_prices: {
        Row: {
          active: boolean
          amount_cents: number
          club_id: string
          created_at: string
          form_id: string
          id: string
          label: string
          position: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          amount_cents: number
          club_id: string
          created_at?: string
          form_id: string
          id?: string
          label: string
          position?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          amount_cents?: number
          club_id?: string
          created_at?: string
          form_id?: string
          id?: string
          label?: string
          position?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "form_prices_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "form_prices_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      form_waivers: {
        Row: {
          club_id: string
          form_id: string
          position: number
          waiver_id: string
        }
        Insert: {
          club_id: string
          form_id: string
          position?: number
          waiver_id: string
        }
        Update: {
          club_id?: string
          form_id?: string
          position?: number
          waiver_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "form_waivers_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "form_waivers_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "form_waivers_club_id_waiver_id_fkey"
            columns: ["club_id", "waiver_id"]
            isOneToOne: false
            referencedRelation: "waivers"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      forms: {
        Row: {
          archived_at: string | null
          capacity: number | null
          closed_at: string | null
          club_id: string
          collect_payment: boolean
          created_at: string
          currency: string
          description: string
          id: string
          kind: string
          participant_mode: string
          revision: number
          slug: string
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          capacity?: number | null
          closed_at?: string | null
          club_id: string
          collect_payment?: boolean
          created_at?: string
          currency?: string
          description?: string
          id?: string
          kind?: string
          participant_mode?: string
          revision?: number
          slug: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          capacity?: number | null
          closed_at?: string | null
          club_id?: string
          collect_payment?: boolean
          created_at?: string
          currency?: string
          description?: string
          id?: string
          kind?: string
          participant_mode?: string
          revision?: number
          slug?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "forms_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      goalkeeper_match_stats: {
        Row: {
          clean_sheets: number
          club_id: string
          created_at: string
          goals_against: number
          id: string
          match_id: string
          mins: number
          played: boolean
          player_id: string
          rating: number | null
          red: number
          saves: number
          starts: boolean
          updated_at: string
          yellow: number
        }
        Insert: {
          clean_sheets?: number
          club_id: string
          created_at?: string
          goals_against?: number
          id?: string
          match_id: string
          mins?: number
          played?: boolean
          player_id: string
          rating?: number | null
          red?: number
          saves?: number
          starts?: boolean
          updated_at?: string
          yellow?: number
        }
        Update: {
          clean_sheets?: number
          club_id?: string
          created_at?: string
          goals_against?: number
          id?: string
          match_id?: string
          mins?: number
          played?: boolean
          player_id?: string
          rating?: number | null
          red?: number
          saves?: number
          starts?: boolean
          updated_at?: string
          yellow?: number
        }
        Relationships: [
          {
            foreignKeyName: "goalkeeper_match_stats_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goalkeeper_match_stats_club_id_match_id_fkey"
            columns: ["club_id", "match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "goalkeeper_match_stats_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      goalkeeper_season_adjustments: {
        Row: {
          clean_sheets: number
          club_id: string
          goals_against: number
          mins: number
          player_id: string
          red: number
          saves: number
          season_id: string
          starts: number
          updated_at: string
          yellow: number
        }
        Insert: {
          clean_sheets?: number
          club_id: string
          goals_against?: number
          mins?: number
          player_id: string
          red?: number
          saves?: number
          season_id: string
          starts?: number
          updated_at?: string
          yellow?: number
        }
        Update: {
          clean_sheets?: number
          club_id?: string
          goals_against?: number
          mins?: number
          player_id?: string
          red?: number
          saves?: number
          season_id?: string
          starts?: number
          updated_at?: string
          yellow?: number
        }
        Relationships: [
          {
            foreignKeyName: "goalkeeper_season_adjustments_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goalkeeper_season_adjustments_club_id_player_id_season_id_fkey"
            columns: ["club_id", "player_id", "season_id"]
            isOneToOne: true
            referencedRelation: "goalkeeper_season_stats"
            referencedColumns: ["club_id", "player_id", "season_id"]
          },
          {
            foreignKeyName: "goalkeeper_season_adjustments_club_id_player_id_season_id_fkey"
            columns: ["club_id", "player_id", "season_id"]
            isOneToOne: true
            referencedRelation: "goalkeeper_season_totals"
            referencedColumns: ["club_id", "player_id", "season_id"]
          },
        ]
      }
      goalkeeper_season_stats: {
        Row: {
          clean_sheets: number
          club_id: string
          goals_against: number
          mins: number
          player_id: string
          red: number
          saves: number
          season_id: string
          starts: number
          updated_at: string
          yellow: number
        }
        Insert: {
          clean_sheets?: number
          club_id: string
          goals_against?: number
          mins?: number
          player_id: string
          red?: number
          saves?: number
          season_id: string
          starts?: number
          updated_at?: string
          yellow?: number
        }
        Update: {
          clean_sheets?: number
          club_id?: string
          goals_against?: number
          mins?: number
          player_id?: string
          red?: number
          saves?: number
          season_id?: string
          starts?: number
          updated_at?: string
          yellow?: number
        }
        Relationships: [
          {
            foreignKeyName: "goalkeeper_season_stats_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goalkeeper_season_stats_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "goalkeeper_season_stats_club_id_season_id_fkey"
            columns: ["club_id", "season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      homepage_hero_content: {
        Row: {
          club_id: string
          eyebrow: string
          headline_line_one: string
          headline_line_two: string
          intro: string
          primary_cta_href: string
          primary_cta_label: string
          secondary_cta_href: string
          secondary_cta_label: string
          updated_at: string
        }
        Insert: {
          club_id: string
          eyebrow?: string
          headline_line_one?: string
          headline_line_two?: string
          intro?: string
          primary_cta_href?: string
          primary_cta_label?: string
          secondary_cta_href?: string
          secondary_cta_label?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          eyebrow?: string
          headline_line_one?: string
          headline_line_two?: string
          intro?: string
          primary_cta_href?: string
          primary_cta_label?: string
          secondary_cta_href?: string
          secondary_cta_label?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "homepage_hero_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      homepage_revamp_content: {
        Row: {
          club_id: string
          content: Json
          episode_poster_media_asset_id: string | null
          footer_logo_media_asset_id: string | null
          header_partner_media_asset_id: string | null
          hero_poster_media_asset_id: string | null
          presentation_config: Json
          previous_hero_poster_media_asset_id: string | null
          raffle_media_asset_id: string | null
          seats_background_media_asset_id: string | null
          ticket_media_asset_id: string | null
          trophy_media_asset_id: string | null
          updated_at: string
        }
        Insert: {
          club_id: string
          content: Json
          episode_poster_media_asset_id?: string | null
          footer_logo_media_asset_id?: string | null
          header_partner_media_asset_id?: string | null
          hero_poster_media_asset_id?: string | null
          presentation_config?: Json
          previous_hero_poster_media_asset_id?: string | null
          raffle_media_asset_id?: string | null
          seats_background_media_asset_id?: string | null
          ticket_media_asset_id?: string | null
          trophy_media_asset_id?: string | null
          updated_at?: string
        }
        Update: {
          club_id?: string
          content?: Json
          episode_poster_media_asset_id?: string | null
          footer_logo_media_asset_id?: string | null
          header_partner_media_asset_id?: string | null
          hero_poster_media_asset_id?: string | null
          presentation_config?: Json
          previous_hero_poster_media_asset_id?: string | null
          raffle_media_asset_id?: string | null
          seats_background_media_asset_id?: string | null
          ticket_media_asset_id?: string | null
          trophy_media_asset_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "homepage_revamp_content_club_id_episode_poster_media_asset_fkey"
            columns: ["club_id", "episode_poster_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_footer_logo_media_asset_id_fkey"
            columns: ["club_id", "footer_logo_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_header_partner_media_asset_fkey"
            columns: ["club_id", "header_partner_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_hero_poster_media_asset_id_fkey"
            columns: ["club_id", "hero_poster_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_raffle_media_asset_id_fkey"
            columns: ["club_id", "raffle_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_seats_background_media_ass_fkey"
            columns: ["club_id", "seats_background_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_ticket_media_asset_id_fkey"
            columns: ["club_id", "ticket_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_content_club_id_trophy_media_asset_id_fkey"
            columns: ["club_id", "trophy_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "homepage_revamp_previous_hero_poster_fk"
            columns: ["club_id", "previous_hero_poster_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      homepage_slideshow_photos: {
        Row: {
          alt: string
          club_id: string
          created_at: string
          id: string
          media_asset_id: string | null
          sort_order: number
          url: string
        }
        Insert: {
          alt?: string
          club_id: string
          created_at?: string
          id?: string
          media_asset_id?: string | null
          sort_order?: number
          url: string
        }
        Update: {
          alt?: string
          club_id?: string
          created_at?: string
          id?: string
          media_asset_id?: string | null
          sort_order?: number
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "homepage_slideshow_photos_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "homepage_slideshow_photos_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      homepage_slideshow_settings: {
        Row: {
          club_id: string
          season_label: string
          updated_at: string
        }
        Insert: {
          club_id: string
          season_label?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          season_label?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "homepage_slideshow_settings_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      homepage_story_section: {
        Row: {
          body_primary: string
          body_secondary: string
          club_id: string
          cta_label: string
          heading: string
          updated_at: string
          visible: boolean
        }
        Insert: {
          body_primary?: string
          body_secondary?: string
          club_id: string
          cta_label?: string
          heading?: string
          updated_at?: string
          visible?: boolean
        }
        Update: {
          body_primary?: string
          body_secondary?: string
          club_id?: string
          cta_label?: string
          heading?: string
          updated_at?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "homepage_story_section_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      league_standings: {
        Row: {
          club_id: string
          created_at: string
          draws: number
          goal_difference: number
          id: string
          is_club: boolean
          logo_asset_id: string | null
          logo_url: string | null
          losses: number
          played: number
          points: number
          season_id: string
          sort_order: number
          team_abbreviation: string | null
          team_name: string
          updated_at: string
          wins: number
        }
        Insert: {
          club_id: string
          created_at?: string
          draws?: number
          goal_difference?: number
          id?: string
          is_club?: boolean
          logo_asset_id?: string | null
          logo_url?: string | null
          losses?: number
          played?: number
          points?: number
          season_id: string
          sort_order?: number
          team_abbreviation?: string | null
          team_name: string
          updated_at?: string
          wins?: number
        }
        Update: {
          club_id?: string
          created_at?: string
          draws?: number
          goal_difference?: number
          id?: string
          is_club?: boolean
          logo_asset_id?: string | null
          logo_url?: string | null
          losses?: number
          played?: number
          points?: number
          season_id?: string
          sort_order?: number
          team_abbreviation?: string | null
          team_name?: string
          updated_at?: string
          wins?: number
        }
        Relationships: [
          {
            foreignKeyName: "league_standings_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "league_standings_club_id_logo_asset_id_fkey"
            columns: ["club_id", "logo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "league_standings_season_fk"
            columns: ["club_id", "season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      league_standings_settings: {
        Row: {
          club_id: string
          eyebrow: string
          intro: string
          title: string
          updated_at: string
        }
        Insert: {
          club_id: string
          eyebrow?: string
          intro?: string
          title?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          eyebrow?: string
          intro?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "league_standings_settings_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      matches: {
        Row: {
          address: string | null
          attendance: number | null
          city: string | null
          club_id: string
          competition: string | null
          created_at: string
          date: string
          home: boolean
          id: string
          league_game: boolean
          league_logo_asset_id: string | null
          league_logo_url: string | null
          opponent: string
          opponent_logo_asset_id: string | null
          opponent_logo_url: string | null
          opponent_score: number | null
          opponent_short_name: string | null
          replay_video_url: string | null
          rose_city_score: number | null
          scorers: Json
          season_id: string
          sponsor_link: string | null
          sponsor_logo_asset_id: string | null
          sponsor_logo_url: string | null
          sponsor_name: string | null
          state: string | null
          summary: Json | null
          time: string
          updated_at: string
          venue: string
        }
        Insert: {
          address?: string | null
          attendance?: number | null
          city?: string | null
          club_id: string
          competition?: string | null
          created_at?: string
          date: string
          home?: boolean
          id?: string
          league_game?: boolean
          league_logo_asset_id?: string | null
          league_logo_url?: string | null
          opponent: string
          opponent_logo_asset_id?: string | null
          opponent_logo_url?: string | null
          opponent_score?: number | null
          opponent_short_name?: string | null
          replay_video_url?: string | null
          rose_city_score?: number | null
          scorers?: Json
          season_id: string
          sponsor_link?: string | null
          sponsor_logo_asset_id?: string | null
          sponsor_logo_url?: string | null
          sponsor_name?: string | null
          state?: string | null
          summary?: Json | null
          time: string
          updated_at?: string
          venue?: string
        }
        Update: {
          address?: string | null
          attendance?: number | null
          city?: string | null
          club_id?: string
          competition?: string | null
          created_at?: string
          date?: string
          home?: boolean
          id?: string
          league_game?: boolean
          league_logo_asset_id?: string | null
          league_logo_url?: string | null
          opponent?: string
          opponent_logo_asset_id?: string | null
          opponent_logo_url?: string | null
          opponent_score?: number | null
          opponent_short_name?: string | null
          replay_video_url?: string | null
          rose_city_score?: number | null
          scorers?: Json
          season_id?: string
          sponsor_link?: string | null
          sponsor_logo_asset_id?: string | null
          sponsor_logo_url?: string | null
          sponsor_name?: string | null
          state?: string | null
          summary?: Json | null
          time?: string
          updated_at?: string
          venue?: string
        }
        Relationships: [
          {
            foreignKeyName: "matches_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matches_club_id_league_logo_asset_id_fkey"
            columns: ["club_id", "league_logo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "matches_club_id_opponent_logo_asset_id_fkey"
            columns: ["club_id", "opponent_logo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "matches_club_id_season_id_fkey"
            columns: ["club_id", "season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "matches_club_id_sponsor_logo_asset_id_fkey"
            columns: ["club_id", "sponsor_logo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      media_assets: {
        Row: {
          byte_size: number
          checksum_sha256: string
          club_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          height: number
          id: string
          media_kind: string
          mime_type: string
          published_at: string | null
          status: string
          storage_bucket: string
          storage_path: string
          surface: string
          unreferenced_since: string | null
          width: number
        }
        Insert: {
          byte_size: number
          checksum_sha256: string
          club_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          height: number
          id?: string
          media_kind: string
          mime_type: string
          published_at?: string | null
          status?: string
          storage_bucket: string
          storage_path: string
          surface: string
          unreferenced_since?: string | null
          width: number
        }
        Update: {
          byte_size?: number
          checksum_sha256?: string
          club_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          height?: number
          id?: string
          media_kind?: string
          mime_type?: string
          published_at?: string | null
          status?: string
          storage_bucket?: string
          storage_path?: string
          surface?: string
          unreferenced_since?: string | null
          width?: number
        }
        Relationships: [
          {
            foreignKeyName: "media_assets_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      media_cleanup_queue: {
        Row: {
          attempts: number
          club_id: string
          completed_at: string | null
          created_at: string
          id: number
          last_error: string | null
          next_attempt_at: string
          reason: string
          storage_bucket: string
          storage_path: string
        }
        Insert: {
          attempts?: number
          club_id: string
          completed_at?: string | null
          created_at?: string
          id?: never
          last_error?: string | null
          next_attempt_at?: string
          reason: string
          storage_bucket: string
          storage_path: string
        }
        Update: {
          attempts?: number
          club_id?: string
          completed_at?: string | null
          created_at?: string
          id?: never
          last_error?: string | null
          next_attempt_at?: string
          reason?: string
          storage_bucket?: string
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "media_cleanup_queue_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      page_daily_breakdowns: {
        Row: {
          club_id: string
          dimension: string
          engaged_ms: number
          local_date: string
          value: string
          views: number
          visitors: number
        }
        Insert: {
          club_id: string
          dimension: string
          engaged_ms?: number
          local_date: string
          value: string
          views?: number
          visitors?: number
        }
        Update: {
          club_id?: string
          dimension?: string
          engaged_ms?: number
          local_date?: string
          value?: string
          views?: number
          visitors?: number
        }
        Relationships: [
          {
            foreignKeyName: "page_daily_breakdowns_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      page_daily_totals: {
        Row: {
          club_id: string
          computed_at: string
          dropped: number
          dropped_heartbeats: number
          engaged_ms: number
          engaged_views: number
          entries: number
          local_date: string
          views: number
          visitors: number
          visits: number
        }
        Insert: {
          club_id: string
          computed_at?: string
          dropped?: number
          dropped_heartbeats?: number
          engaged_ms?: number
          engaged_views?: number
          entries?: number
          local_date: string
          views?: number
          visitors?: number
          visits?: number
        }
        Update: {
          club_id?: string
          computed_at?: string
          dropped?: number
          dropped_heartbeats?: number
          engaged_ms?: number
          engaged_views?: number
          entries?: number
          local_date?: string
          views?: number
          visitors?: number
          visits?: number
        }
        Relationships: [
          {
            foreignKeyName: "page_daily_totals_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      page_events: {
        Row: {
          city: string | null
          club_id: string
          country: string | null
          device: string
          engaged_ms: number | null
          event_type: string
          id: number
          is_entry: boolean
          is_staff: boolean
          local_date: string
          occurred_at: string
          path: string
          referrer_host: string | null
          source_type: string
          sponsor_id: string | null
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
          visit_id: string
          visitor_hash: string
        }
        Insert: {
          city?: string | null
          club_id: string
          country?: string | null
          device: string
          engaged_ms?: number | null
          event_type: string
          id?: never
          is_entry: boolean
          is_staff?: boolean
          local_date: string
          occurred_at?: string
          path: string
          referrer_host?: string | null
          source_type: string
          sponsor_id?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
          visit_id: string
          visitor_hash: string
        }
        Update: {
          city?: string | null
          club_id?: string
          country?: string | null
          device?: string
          engaged_ms?: number | null
          event_type?: string
          id?: never
          is_entry?: boolean
          is_staff?: boolean
          local_date?: string
          occurred_at?: string
          path?: string
          referrer_host?: string | null
          source_type?: string
          sponsor_id?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
          visit_id?: string
          visitor_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "page_events_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      player_match_stats: {
        Row: {
          assists: number
          club_id: string
          created_at: string
          fouls: number
          fouls_suffered: number
          goals: number
          id: string
          match_id: string
          mins: number
          offsides: number
          played: boolean
          player_id: string
          rating: number | null
          red: number
          starts: boolean
          tackles: number
          updated_at: string
          yellow: number
        }
        Insert: {
          assists?: number
          club_id: string
          created_at?: string
          fouls?: number
          fouls_suffered?: number
          goals?: number
          id?: string
          match_id: string
          mins?: number
          offsides?: number
          played?: boolean
          player_id: string
          rating?: number | null
          red?: number
          starts?: boolean
          tackles?: number
          updated_at?: string
          yellow?: number
        }
        Update: {
          assists?: number
          club_id?: string
          created_at?: string
          fouls?: number
          fouls_suffered?: number
          goals?: number
          id?: string
          match_id?: string
          mins?: number
          offsides?: number
          played?: boolean
          player_id?: string
          rating?: number | null
          red?: number
          starts?: boolean
          tackles?: number
          updated_at?: string
          yellow?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_match_stats_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_match_stats_club_id_match_id_fkey"
            columns: ["club_id", "match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "player_match_stats_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      player_photos: {
        Row: {
          club_id: string
          created_at: string
          id: string
          media_asset_id: string | null
          player_id: string
          sort_order: number
          url: string
        }
        Insert: {
          club_id: string
          created_at?: string
          id?: string
          media_asset_id?: string | null
          player_id: string
          sort_order?: number
          url: string
        }
        Update: {
          club_id?: string
          created_at?: string
          id?: string
          media_asset_id?: string | null
          player_id?: string
          sort_order?: number
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "player_photos_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_photos_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "player_photos_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      player_season_adjustments: {
        Row: {
          assists: number
          club_id: string
          fouls: number
          fouls_suffered: number
          goals: number
          mins: number
          offsides: number
          player_id: string
          red: number
          season_id: string
          starts: number
          tackles: number
          updated_at: string
          yellow: number
        }
        Insert: {
          assists?: number
          club_id: string
          fouls?: number
          fouls_suffered?: number
          goals?: number
          mins?: number
          offsides?: number
          player_id: string
          red?: number
          season_id: string
          starts?: number
          tackles?: number
          updated_at?: string
          yellow?: number
        }
        Update: {
          assists?: number
          club_id?: string
          fouls?: number
          fouls_suffered?: number
          goals?: number
          mins?: number
          offsides?: number
          player_id?: string
          red?: number
          season_id?: string
          starts?: number
          tackles?: number
          updated_at?: string
          yellow?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_season_adjustments_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_season_adjustments_club_id_player_id_season_id_fkey"
            columns: ["club_id", "player_id", "season_id"]
            isOneToOne: true
            referencedRelation: "player_season_stats"
            referencedColumns: ["club_id", "player_id", "season_id"]
          },
          {
            foreignKeyName: "player_season_adjustments_club_id_player_id_season_id_fkey"
            columns: ["club_id", "player_id", "season_id"]
            isOneToOne: true
            referencedRelation: "player_season_totals"
            referencedColumns: ["club_id", "player_id", "season_id"]
          },
        ]
      }
      player_season_stats: {
        Row: {
          assists: number
          club_id: string
          fouls: number
          fouls_suffered: number
          goals: number
          mins: number
          offsides: number
          player_id: string
          red: number
          season_id: string
          starts: number
          tackles: number
          updated_at: string
          yellow: number
        }
        Insert: {
          assists?: number
          club_id: string
          fouls?: number
          fouls_suffered?: number
          goals?: number
          mins?: number
          offsides?: number
          player_id: string
          red?: number
          season_id: string
          starts?: number
          tackles?: number
          updated_at?: string
          yellow?: number
        }
        Update: {
          assists?: number
          club_id?: string
          fouls?: number
          fouls_suffered?: number
          goals?: number
          mins?: number
          offsides?: number
          player_id?: string
          red?: number
          season_id?: string
          starts?: number
          tackles?: number
          updated_at?: string
          yellow?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_season_stats_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_season_stats_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "player_season_stats_club_id_season_id_fkey"
            columns: ["club_id", "season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      players: {
        Row: {
          active: boolean
          age: number
          bio: string | null
          caption: string | null
          club_id: string
          created_at: string
          foot: string | null
          height: string
          hometown: string
          id: string
          name: string
          nationality: string
          number: number
          photo_asset_id: string | null
          photo_url: string
          position: string
          previous_club: string | null
          pronunciation: string | null
          school: string | null
          updated_at: string
          weight: string
        }
        Insert: {
          active?: boolean
          age: number
          bio?: string | null
          caption?: string | null
          club_id: string
          created_at?: string
          foot?: string | null
          height?: string
          hometown?: string
          id?: string
          name: string
          nationality?: string
          number: number
          photo_asset_id?: string | null
          photo_url?: string
          position: string
          previous_club?: string | null
          pronunciation?: string | null
          school?: string | null
          updated_at?: string
          weight?: string
        }
        Update: {
          active?: boolean
          age?: number
          bio?: string | null
          caption?: string | null
          club_id?: string
          created_at?: string
          foot?: string | null
          height?: string
          hometown?: string
          id?: string
          name?: string
          nationality?: string
          number?: number
          photo_asset_id?: string | null
          photo_url?: string
          position?: string
          previous_club?: string | null
          pronunciation?: string | null
          school?: string | null
          updated_at?: string
          weight?: string
        }
        Relationships: [
          {
            foreignKeyName: "players_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "players_club_id_photo_asset_id_fkey"
            columns: ["club_id", "photo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      presentation_documents: {
        Row: {
          club_id: string
          configuration: Json
          configuration_digest: string
          created_at: string
          created_by: string
          id: string
          schema_version: number
          template_id: string
          template_version: number
          version: number
        }
        Insert: {
          club_id: string
          configuration: Json
          configuration_digest: string
          created_at?: string
          created_by: string
          id?: string
          schema_version: number
          template_id: string
          template_version: number
          version: number
        }
        Update: {
          club_id?: string
          configuration?: Json
          configuration_digest?: string
          created_at?: string
          created_by?: string
          id?: string
          schema_version?: number
          template_id?: string
          template_version?: number
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "presentation_documents_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      presentation_publications: {
        Row: {
          action: string
          club_id: string
          created_at: string
          created_by: string
          id: string
          next_configuration_digest: string
          next_document_id: string
          override_reason: string | null
          previous_document_id: string | null
          validation_result: Json
        }
        Insert: {
          action: string
          club_id: string
          created_at?: string
          created_by: string
          id?: string
          next_configuration_digest: string
          next_document_id: string
          override_reason?: string | null
          previous_document_id?: string | null
          validation_result: Json
        }
        Update: {
          action?: string
          club_id?: string
          created_at?: string
          created_by?: string
          id?: string
          next_configuration_digest?: string
          next_document_id?: string
          override_reason?: string | null
          previous_document_id?: string | null
          validation_result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "presentation_publications_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "presentation_publications_next_fkey"
            columns: ["club_id", "next_document_id"]
            isOneToOne: false
            referencedRelation: "presentation_documents"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "presentation_publications_previous_fkey"
            columns: ["club_id", "previous_document_id"]
            isOneToOne: false
            referencedRelation: "presentation_documents"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      presentation_state: {
        Row: {
          club_id: string
          draft_document_id: string | null
          published_document_id: string | null
          updated_at: string
          updated_by: string
        }
        Insert: {
          club_id: string
          draft_document_id?: string | null
          published_document_id?: string | null
          updated_at?: string
          updated_by: string
        }
        Update: {
          club_id?: string
          draft_document_id?: string | null
          published_document_id?: string | null
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "presentation_state_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "presentation_state_draft_fkey"
            columns: ["club_id", "draft_document_id"]
            isOneToOne: false
            referencedRelation: "presentation_documents"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "presentation_state_published_fkey"
            columns: ["club_id", "published_document_id"]
            isOneToOne: false
            referencedRelation: "presentation_documents"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      program_media: {
        Row: {
          alt: string
          club_id: string
          created_at: string
          id: string
          media_asset_id: string | null
          program_id: string
          sort_order: number
          updated_at: string
          url: string
        }
        Insert: {
          alt?: string
          club_id: string
          created_at?: string
          id?: string
          media_asset_id?: string | null
          program_id: string
          sort_order?: number
          updated_at?: string
          url?: string
        }
        Update: {
          alt?: string
          club_id?: string
          created_at?: string
          id?: string
          media_asset_id?: string | null
          program_id?: string
          sort_order?: number
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "program_media_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "program_media_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "program_media_club_id_program_id_fkey"
            columns: ["club_id", "program_id"]
            isOneToOne: false
            referencedRelation: "programs"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      programs: {
        Row: {
          body: string
          club_id: string
          created_at: string
          detail_media_asset_id: string | null
          display_title: string
          external_cta_href: string
          external_cta_label: string
          hero_media_asset_id: string | null
          highlights: Json
          id: string
          kicker: string
          layout_variant: string
          nav_label: string
          registration_body: string
          registration_enabled: boolean
          registration_eyebrow: string
          registration_form_id: string | null
          registration_headline: string
          registration_pending_body: string
          registration_pending_label: string
          sign_up_by_contact: boolean
          sign_ups_closed: boolean
          slug: string
          sort_order: number
          status: string
          summary: string
          updated_at: string
        }
        Insert: {
          body?: string
          club_id: string
          created_at?: string
          detail_media_asset_id?: string | null
          display_title: string
          external_cta_href?: string
          external_cta_label?: string
          hero_media_asset_id?: string | null
          highlights?: Json
          id?: string
          kicker?: string
          layout_variant?: string
          nav_label?: string
          registration_body?: string
          registration_enabled?: boolean
          registration_eyebrow?: string
          registration_form_id?: string | null
          registration_headline?: string
          registration_pending_body?: string
          registration_pending_label?: string
          sign_up_by_contact?: boolean
          sign_ups_closed?: boolean
          slug: string
          sort_order?: number
          status?: string
          summary?: string
          updated_at?: string
        }
        Update: {
          body?: string
          club_id?: string
          created_at?: string
          detail_media_asset_id?: string | null
          display_title?: string
          external_cta_href?: string
          external_cta_label?: string
          hero_media_asset_id?: string | null
          highlights?: Json
          id?: string
          kicker?: string
          layout_variant?: string
          nav_label?: string
          registration_body?: string
          registration_enabled?: boolean
          registration_eyebrow?: string
          registration_form_id?: string | null
          registration_headline?: string
          registration_pending_body?: string
          registration_pending_label?: string
          sign_up_by_contact?: boolean
          sign_ups_closed?: boolean
          slug?: string
          sort_order?: number
          status?: string
          summary?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "programs_club_id_detail_media_asset_id_fkey"
            columns: ["club_id", "detail_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "programs_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "programs_club_id_hero_media_asset_id_fkey"
            columns: ["club_id", "hero_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "programs_registration_form_tenant_fkey"
            columns: ["club_id", "registration_form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      programs_page_content: {
        Row: {
          closing_body: string
          closing_cta_label: string
          closing_heading_line_one: string
          closing_heading_line_two: string
          club_id: string
          hero_eyebrow: string
          hero_headline_line_one: string
          hero_headline_line_two: string
          hero_intro: string
          pathway_eyebrow: string
          pathway_heading: string
          pathway_intro: string
          updated_at: string
        }
        Insert: {
          closing_body?: string
          closing_cta_label?: string
          closing_heading_line_one?: string
          closing_heading_line_two?: string
          club_id: string
          hero_eyebrow?: string
          hero_headline_line_one?: string
          hero_headline_line_two?: string
          hero_intro?: string
          pathway_eyebrow?: string
          pathway_heading?: string
          pathway_intro?: string
          updated_at?: string
        }
        Update: {
          closing_body?: string
          closing_cta_label?: string
          closing_heading_line_one?: string
          closing_heading_line_two?: string
          club_id?: string
          hero_eyebrow?: string
          hero_headline_line_one?: string
          hero_headline_line_two?: string
          hero_intro?: string
          pathway_eyebrow?: string
          pathway_heading?: string
          pathway_intro?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "programs_page_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      registration_form_fields: {
        Row: {
          club_id: string
          created_at: string
          field_key: string
          field_type: string
          form_id: string
          id: string
          is_core: boolean
          label: string
          options: Json
          participant_scope: string
          position: number
          required: boolean
          updated_at: string
        }
        Insert: {
          club_id: string
          created_at?: string
          field_key: string
          field_type: string
          form_id: string
          id?: string
          is_core?: boolean
          label: string
          options?: Json
          participant_scope?: string
          position?: number
          required?: boolean
          updated_at?: string
        }
        Update: {
          club_id?: string
          created_at?: string
          field_key?: string
          field_type?: string
          form_id?: string
          id?: string
          is_core?: boolean
          label?: string
          options?: Json
          participant_scope?: string
          position?: number
          required?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "registration_form_fields_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "registration_form_fields_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "registration_forms"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      registration_forms: {
        Row: {
          archived_at: string | null
          closed_at: string | null
          club_id: string
          created_at: string
          description: string
          id: string
          participant_mode: string
          slug: string
          status: string
          title: string
          updated_at: string
          waiver_text: string
        }
        Insert: {
          archived_at?: string | null
          closed_at?: string | null
          club_id: string
          created_at?: string
          description?: string
          id?: string
          participant_mode?: string
          slug: string
          status?: string
          title: string
          updated_at?: string
          waiver_text?: string
        }
        Update: {
          archived_at?: string | null
          closed_at?: string | null
          club_id?: string
          created_at?: string
          description?: string
          id?: string
          participant_mode?: string
          slug?: string
          status?: string
          title?: string
          updated_at?: string
          waiver_text?: string
        }
        Relationships: [
          {
            foreignKeyName: "registration_forms_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      registration_price_options: {
        Row: {
          active: boolean
          amount_cents: number
          club_id: string
          created_at: string
          form_id: string
          id: string
          label: string
          position: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          amount_cents: number
          club_id: string
          created_at?: string
          form_id: string
          id?: string
          label: string
          position?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          amount_cents?: number
          club_id?: string
          created_at?: string
          form_id?: string
          id?: string
          label?: string
          position?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "registration_price_options_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "registration_price_options_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "registration_forms"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      registrations: {
        Row: {
          admin_email_status: string
          amount_cents: number
          amount_refunded_cents: number
          answers: Json
          club_id: string
          email_error: string | null
          expires_at: string
          form_id: string
          id: string
          paid_at: string | null
          participant_type: string
          payment_recovery_detected_at: string | null
          payment_recovery_reason: string | null
          payment_recovery_required: boolean
          price_label: string
          price_option_id: string
          refunded_at: string | null
          registrant_email: string
          registrant_email_status: string
          status: string
          status_token_hash: string
          stripe_checkout_session_id: string | null
          stripe_payment_intent_id: string | null
          submitted_at: string
          waiver_accepted_at: string
        }
        Insert: {
          admin_email_status?: string
          amount_cents: number
          amount_refunded_cents?: number
          answers: Json
          club_id: string
          email_error?: string | null
          expires_at?: string
          form_id: string
          id?: string
          paid_at?: string | null
          participant_type: string
          payment_recovery_detected_at?: string | null
          payment_recovery_reason?: string | null
          payment_recovery_required?: boolean
          price_label: string
          price_option_id: string
          refunded_at?: string | null
          registrant_email: string
          registrant_email_status?: string
          status?: string
          status_token_hash: string
          stripe_checkout_session_id?: string | null
          stripe_payment_intent_id?: string | null
          submitted_at?: string
          waiver_accepted_at: string
        }
        Update: {
          admin_email_status?: string
          amount_cents?: number
          amount_refunded_cents?: number
          answers?: Json
          club_id?: string
          email_error?: string | null
          expires_at?: string
          form_id?: string
          id?: string
          paid_at?: string | null
          participant_type?: string
          payment_recovery_detected_at?: string | null
          payment_recovery_reason?: string | null
          payment_recovery_required?: boolean
          price_label?: string
          price_option_id?: string
          refunded_at?: string | null
          registrant_email?: string
          registrant_email_status?: string
          status?: string
          status_token_hash?: string
          stripe_checkout_session_id?: string | null
          stripe_payment_intent_id?: string | null
          submitted_at?: string
          waiver_accepted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "registrations_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "registrations_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "registration_forms"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "registrations_club_id_form_id_price_option_id_fkey"
            columns: ["club_id", "form_id", "price_option_id"]
            isOneToOne: false
            referencedRelation: "registration_price_options"
            referencedColumns: ["club_id", "form_id", "id"]
          },
        ]
      }
      seasons: {
        Row: {
          active: boolean
          club_id: string
          created_at: string
          end_year: number
          id: string
          label: string
          standings_from_scores: boolean
          start_year: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          club_id: string
          created_at?: string
          end_year: number
          id?: string
          label: string
          standings_from_scores?: boolean
          start_year: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          club_id?: string
          created_at?: string
          end_year?: number
          id?: string
          label?: string
          standings_from_scores?: boolean
          start_year?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "seasons_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_carousel_photos: {
        Row: {
          club_id: string
          created_at: string
          id: string
          kit_variant: string
          media_asset_id: string | null
          sort_order: number
          url: string
        }
        Insert: {
          club_id: string
          created_at?: string
          id?: string
          kit_variant: string
          media_asset_id?: string | null
          sort_order?: number
          url: string
        }
        Update: {
          club_id?: string
          created_at?: string
          id?: string
          kit_variant?: string
          media_asset_id?: string | null
          sort_order?: number
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_carousel_photos_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_carousel_photos_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      shop_kit_photos: {
        Row: {
          club_id: string
          created_at: string
          id: string
          kit_variant: string
          media_asset_id: string | null
          sort_order: number
          surface: string
          url: string
        }
        Insert: {
          club_id: string
          created_at?: string
          id?: string
          kit_variant: string
          media_asset_id?: string | null
          sort_order?: number
          surface: string
          url: string
        }
        Update: {
          club_id?: string
          created_at?: string
          id?: string
          kit_variant?: string
          media_asset_id?: string | null
          sort_order?: number
          surface?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_kit_photos_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_kit_photos_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      shop_kit_section: {
        Row: {
          bullet_points: Json
          club_id: string
          cta_label: string
          cta_link: string
          description: string
          eyebrow: string
          id: string
          kit_variant: string
          store_note: string
          surface: string
          title: string
          updated_at: string
        }
        Insert: {
          bullet_points?: Json
          club_id: string
          cta_label?: string
          cta_link?: string
          description?: string
          eyebrow?: string
          id?: string
          kit_variant: string
          store_note?: string
          surface: string
          title?: string
          updated_at?: string
        }
        Update: {
          bullet_points?: Json
          club_id?: string
          cta_label?: string
          cta_link?: string
          description?: string
          eyebrow?: string
          id?: string
          kit_variant?: string
          store_note?: string
          surface?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_kit_section_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_purchase_details: {
        Row: {
          cards: Json
          club_id: string
          cta_eyebrow: string
          cta_label: string
          cta_link: string
          cta_text: string
          heading: string
          updated_at: string
        }
        Insert: {
          cards?: Json
          club_id: string
          cta_eyebrow?: string
          cta_label?: string
          cta_link?: string
          cta_text?: string
          heading?: string
          updated_at?: string
        }
        Update: {
          cards?: Json
          club_id?: string
          cta_eyebrow?: string
          cta_label?: string
          cta_link?: string
          cta_text?: string
          heading?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_purchase_details_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      signup_payment_attempts: {
        Row: {
          capture_before: string | null
          capture_mode: string
          club_id: string
          created_at: string
          environment: string
          expires_at: string
          id: string
          outcome: string
          payment_id: string
          provider: string
          provider_checkout_id: string
          provider_payment_intent_id: string | null
        }
        Insert: {
          capture_before?: string | null
          capture_mode?: string
          club_id: string
          created_at?: string
          environment: string
          expires_at: string
          id?: string
          outcome?: string
          payment_id: string
          provider: string
          provider_checkout_id: string
          provider_payment_intent_id?: string | null
        }
        Update: {
          capture_before?: string | null
          capture_mode?: string
          club_id?: string
          created_at?: string
          environment?: string
          expires_at?: string
          id?: string
          outcome?: string
          payment_id?: string
          provider?: string
          provider_checkout_id?: string
          provider_payment_intent_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "signup_payment_attempts_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signup_payment_attempts_club_id_payment_id_fkey"
            columns: ["club_id", "payment_id"]
            isOneToOne: false
            referencedRelation: "signup_payments"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      signup_payment_events: {
        Row: {
          actor_type: string
          actor_user_id: string | null
          amount_cents: number | null
          club_id: string
          created_at: string
          from_status: string | null
          id: number
          payment_id: string
          provider_event_id: string | null
          reason: string | null
          to_status: string
        }
        Insert: {
          actor_type: string
          actor_user_id?: string | null
          amount_cents?: number | null
          club_id: string
          created_at?: string
          from_status?: string | null
          id?: never
          payment_id: string
          provider_event_id?: string | null
          reason?: string | null
          to_status: string
        }
        Update: {
          actor_type?: string
          actor_user_id?: string | null
          amount_cents?: number | null
          club_id?: string
          created_at?: string
          from_status?: string | null
          id?: never
          payment_id?: string
          provider_event_id?: string | null
          reason?: string | null
          to_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "signup_payment_events_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signup_payment_events_club_id_payment_id_fkey"
            columns: ["club_id", "payment_id"]
            isOneToOne: false
            referencedRelation: "signup_payments"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      signup_payments: {
        Row: {
          amount_cents: number
          amount_refunded_cents: number
          club_id: string
          confirmed_at: string | null
          confirmed_by: string | null
          confirmed_via: string | null
          created_at: string
          currency: string
          id: string
          method_id: string | null
          method_kind: string | null
          paid_attempt_id: string | null
          provider: string | null
          provider_payment_id: string | null
          signup_id: string
          status: string
        }
        Insert: {
          amount_cents: number
          amount_refunded_cents?: number
          club_id: string
          confirmed_at?: string | null
          confirmed_by?: string | null
          confirmed_via?: string | null
          created_at?: string
          currency?: string
          id?: string
          method_id?: string | null
          method_kind?: string | null
          paid_attempt_id?: string | null
          provider?: string | null
          provider_payment_id?: string | null
          signup_id: string
          status?: string
        }
        Update: {
          amount_cents?: number
          amount_refunded_cents?: number
          club_id?: string
          confirmed_at?: string | null
          confirmed_by?: string | null
          confirmed_via?: string | null
          created_at?: string
          currency?: string
          id?: string
          method_id?: string | null
          method_kind?: string | null
          paid_attempt_id?: string | null
          provider?: string | null
          provider_payment_id?: string | null
          signup_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "signup_payments_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signup_payments_club_id_method_id_fkey"
            columns: ["club_id", "method_id"]
            isOneToOne: false
            referencedRelation: "club_payment_methods"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "signup_payments_club_id_paid_attempt_id_fkey"
            columns: ["club_id", "paid_attempt_id"]
            isOneToOne: false
            referencedRelation: "signup_payment_attempts"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "signup_payments_club_id_signup_id_fkey"
            columns: ["club_id", "signup_id"]
            isOneToOne: false
            referencedRelation: "signup_list"
            referencedColumns: ["club_id", "signup_id"]
          },
          {
            foreignKeyName: "signup_payments_club_id_signup_id_fkey"
            columns: ["club_id", "signup_id"]
            isOneToOne: false
            referencedRelation: "signups"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      signups: {
        Row: {
          amount_cents: number | null
          answers: Json
          cancelled_at: string | null
          cancelled_by: string | null
          club_id: string
          contact_email: string
          contact_email_normalized: string | null
          form_id: string
          id: string
          participant_type: string
          price_label: string | null
          price_option_id: string | null
          spot_confirmed_at: string | null
          status_token_hash: string
          submission_id: string
          submitted_at: string
        }
        Insert: {
          amount_cents?: number | null
          answers: Json
          cancelled_at?: string | null
          cancelled_by?: string | null
          club_id: string
          contact_email: string
          contact_email_normalized?: string | null
          form_id: string
          id?: string
          participant_type: string
          price_label?: string | null
          price_option_id?: string | null
          spot_confirmed_at?: string | null
          status_token_hash: string
          submission_id: string
          submitted_at?: string
        }
        Update: {
          amount_cents?: number | null
          answers?: Json
          cancelled_at?: string | null
          cancelled_by?: string | null
          club_id?: string
          contact_email?: string
          contact_email_normalized?: string | null
          form_id?: string
          id?: string
          participant_type?: string
          price_label?: string | null
          price_option_id?: string | null
          spot_confirmed_at?: string | null
          status_token_hash?: string
          submission_id?: string
          submitted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "signups_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signups_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "signups_club_id_price_option_id_fkey"
            columns: ["club_id", "price_option_id"]
            isOneToOne: false
            referencedRelation: "form_prices"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      site_branding: {
        Row: {
          club_id: string
          club_logo_asset_id: string | null
          club_logo_path: string
          footer_tagline: string
          inverse_logo_asset_id: string | null
          inverse_logo_path: string
          updated_at: string
        }
        Insert: {
          club_id: string
          club_logo_asset_id?: string | null
          club_logo_path?: string
          footer_tagline?: string
          inverse_logo_asset_id?: string | null
          inverse_logo_path?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          club_logo_asset_id?: string | null
          club_logo_path?: string
          footer_tagline?: string
          inverse_logo_asset_id?: string | null
          inverse_logo_path?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "site_branding_club_id_club_logo_asset_id_fkey"
            columns: ["club_id", "club_logo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "site_branding_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "site_branding_club_id_inverse_logo_asset_id_fkey"
            columns: ["club_id", "inverse_logo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      site_social_links: {
        Row: {
          club_id: string
          href: string
          icon: string
          id: string
          label: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          club_id: string
          href: string
          icon: string
          id: string
          label: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          club_id?: string
          href?: string
          icon?: string
          id?: string
          label?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "site_social_links_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      site_sponsor_logos: {
        Row: {
          club_id: string
          created_at: string
          id: string
          logo_url: string
          media_asset_id: string | null
          name: string
          placement: string | null
          show_in_footer: boolean
          show_on_homepage: boolean
          sort_order: number
          website_url: string | null
        }
        Insert: {
          club_id: string
          created_at?: string
          id?: string
          logo_url: string
          media_asset_id?: string | null
          name: string
          placement?: string | null
          show_in_footer?: boolean
          show_on_homepage?: boolean
          sort_order?: number
          website_url?: string | null
        }
        Update: {
          club_id?: string
          created_at?: string
          id?: string
          logo_url?: string
          media_asset_id?: string | null
          name?: string
          placement?: string | null
          show_in_footer?: boolean
          show_on_homepage?: boolean
          sort_order?: number
          website_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "site_sponsor_logos_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "site_sponsor_logos_club_id_media_asset_id_fkey"
            columns: ["club_id", "media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      sponsor_daily_rollups: {
        Row: {
          clicks: number
          club_id: string
          local_date: string
          logo_viewers: number
          logo_views: number
          rule_version: number
          sponsor_id: string
        }
        Insert: {
          clicks?: number
          club_id: string
          local_date: string
          logo_viewers?: number
          logo_views?: number
          rule_version?: number
          sponsor_id: string
        }
        Update: {
          clicks?: number
          club_id?: string
          local_date?: string
          logo_viewers?: number
          logo_views?: number
          rule_version?: number
          sponsor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sponsor_daily_rollups_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      staff: {
        Row: {
          active: boolean
          bio: string | null
          club_id: string
          created_at: string
          hometown: string
          id: string
          initials: string
          name: string
          nationality: string
          photo_asset_id: string | null
          photo_url: string
          role: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          bio?: string | null
          club_id: string
          created_at?: string
          hometown?: string
          id?: string
          initials?: string
          name: string
          nationality?: string
          photo_asset_id?: string | null
          photo_url?: string
          role: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          bio?: string | null
          club_id?: string
          created_at?: string
          hometown?: string
          id?: string
          initials?: string
          name?: string
          nationality?: string
          photo_asset_id?: string | null
          photo_url?: string
          role?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "staff_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "staff_club_id_photo_asset_id_fkey"
            columns: ["club_id", "photo_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      stripe_events: {
        Row: {
          applied_at: string | null
          club_id: string | null
          created_at: string
          environment: string
          event_type: string
          id: string
          outcome: string
          payload_digest: string
          rejection_code: string | null
          stripe_created_at: string
        }
        Insert: {
          applied_at?: string | null
          club_id?: string | null
          created_at?: string
          environment: string
          event_type: string
          id: string
          outcome?: string
          payload_digest: string
          rejection_code?: string | null
          stripe_created_at: string
        }
        Update: {
          applied_at?: string | null
          club_id?: string | null
          created_at?: string
          environment?: string
          event_type?: string
          id?: string
          outcome?: string
          payload_digest?: string
          rejection_code?: string | null
          stripe_created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stripe_events_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      tryouts: {
        Row: {
          closed_message: string
          club_id: string
          cost_text: string
          created_at: string
          cta_label: string
          eligibility_copy: string
          event_date: string | null
          eyebrow: string
          headline: string
          hero_media_asset_id: string | null
          hidden: boolean
          id: string
          intro: string
          location: string
          preparation_copy: string
          program_id: string | null
          registration_form_id: string | null
          registration_href: string
          sign_up_by_contact: boolean
          sort_order: number
          status: string
          stays_open_after_date: boolean
          updated_at: string
          what_to_expect_copy: string
        }
        Insert: {
          closed_message?: string
          club_id: string
          cost_text?: string
          created_at?: string
          cta_label?: string
          eligibility_copy?: string
          event_date?: string | null
          eyebrow?: string
          headline?: string
          hero_media_asset_id?: string | null
          hidden?: boolean
          id?: string
          intro?: string
          location?: string
          preparation_copy?: string
          program_id?: string | null
          registration_form_id?: string | null
          registration_href?: string
          sign_up_by_contact?: boolean
          sort_order?: number
          status?: string
          stays_open_after_date?: boolean
          updated_at?: string
          what_to_expect_copy?: string
        }
        Update: {
          closed_message?: string
          club_id?: string
          cost_text?: string
          created_at?: string
          cta_label?: string
          eligibility_copy?: string
          event_date?: string | null
          eyebrow?: string
          headline?: string
          hero_media_asset_id?: string | null
          hidden?: boolean
          id?: string
          intro?: string
          location?: string
          preparation_copy?: string
          program_id?: string | null
          registration_form_id?: string | null
          registration_href?: string
          sign_up_by_contact?: boolean
          sort_order?: number
          status?: string
          stays_open_after_date?: boolean
          updated_at?: string
          what_to_expect_copy?: string
        }
        Relationships: [
          {
            foreignKeyName: "tryouts_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tryouts_club_id_hero_media_asset_id_fkey"
            columns: ["club_id", "hero_media_asset_id"]
            isOneToOne: false
            referencedRelation: "media_assets"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "tryouts_club_id_program_id_fkey"
            columns: ["club_id", "program_id"]
            isOneToOne: false
            referencedRelation: "programs"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "tryouts_registration_form_tenant_fkey"
            columns: ["club_id", "registration_form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      tryouts_page_content: {
        Row: {
          club_id: string
          intro_no_tryouts: string
          intro_with_tryouts: string
          updated_at: string
        }
        Insert: {
          club_id: string
          intro_no_tryouts?: string
          intro_with_tryouts?: string
          updated_at?: string
        }
        Update: {
          club_id?: string
          intro_no_tryouts?: string
          intro_with_tryouts?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tryouts_page_content_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: true
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
      waiver_requests: {
        Row: {
          club_id: string
          expires_at: string
          id: string
          last_reminded_at: string | null
          recipient_email: string
          recipient_email_normalized: string | null
          reminder_count: number
          revoked_at: string | null
          sent_at: string
          sent_by: string | null
          signup_id: string | null
          token_hash: string
          waiver_id: string
        }
        Insert: {
          club_id: string
          expires_at: string
          id?: string
          last_reminded_at?: string | null
          recipient_email: string
          recipient_email_normalized?: string | null
          reminder_count?: number
          revoked_at?: string | null
          sent_at?: string
          sent_by?: string | null
          signup_id?: string | null
          token_hash: string
          waiver_id: string
        }
        Update: {
          club_id?: string
          expires_at?: string
          id?: string
          last_reminded_at?: string | null
          recipient_email?: string
          recipient_email_normalized?: string | null
          reminder_count?: number
          revoked_at?: string | null
          sent_at?: string
          sent_by?: string | null
          signup_id?: string | null
          token_hash?: string
          waiver_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "waiver_requests_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_requests_club_id_signup_id_fkey"
            columns: ["club_id", "signup_id"]
            isOneToOne: false
            referencedRelation: "signup_list"
            referencedColumns: ["club_id", "signup_id"]
          },
          {
            foreignKeyName: "waiver_requests_club_id_signup_id_fkey"
            columns: ["club_id", "signup_id"]
            isOneToOne: false
            referencedRelation: "signups"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "waiver_requests_club_id_waiver_id_fkey"
            columns: ["club_id", "waiver_id"]
            isOneToOne: false
            referencedRelation: "waivers"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      waiver_signatures: {
        Row: {
          club_id: string
          content_sha256: string
          id: string
          request_id: string | null
          signed_at: string
          signed_for_name: string | null
          signer_email: string
          signer_email_normalized: string | null
          signup_id: string | null
          typed_name: string
          waiver_id: string
          waiver_version_id: string
        }
        Insert: {
          club_id: string
          content_sha256: string
          id?: string
          request_id?: string | null
          signed_at?: string
          signed_for_name?: string | null
          signer_email: string
          signer_email_normalized?: string | null
          signup_id?: string | null
          typed_name: string
          waiver_id: string
          waiver_version_id: string
        }
        Update: {
          club_id?: string
          content_sha256?: string
          id?: string
          request_id?: string | null
          signed_at?: string
          signed_for_name?: string | null
          signer_email?: string
          signer_email_normalized?: string | null
          signup_id?: string | null
          typed_name?: string
          waiver_id?: string
          waiver_version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "waiver_signatures_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_signatures_club_id_request_id_fkey"
            columns: ["club_id", "request_id"]
            isOneToOne: false
            referencedRelation: "waiver_requests"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "waiver_signatures_club_id_signup_id_fkey"
            columns: ["club_id", "signup_id"]
            isOneToOne: false
            referencedRelation: "signup_list"
            referencedColumns: ["club_id", "signup_id"]
          },
          {
            foreignKeyName: "waiver_signatures_club_id_signup_id_fkey"
            columns: ["club_id", "signup_id"]
            isOneToOne: false
            referencedRelation: "signups"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "waiver_signatures_club_id_waiver_id_fkey"
            columns: ["club_id", "waiver_id"]
            isOneToOne: false
            referencedRelation: "waivers"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "waiver_signatures_club_id_waiver_version_id_fkey"
            columns: ["club_id", "waiver_version_id"]
            isOneToOne: false
            referencedRelation: "waiver_versions"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      waiver_versions: {
        Row: {
          body: string
          club_id: string
          content_sha256: string
          id: string
          published_at: string
          published_by: string | null
          version_number: number
          waiver_id: string
        }
        Insert: {
          body: string
          club_id: string
          content_sha256: string
          id?: string
          published_at?: string
          published_by?: string | null
          version_number: number
          waiver_id: string
        }
        Update: {
          body?: string
          club_id?: string
          content_sha256?: string
          id?: string
          published_at?: string
          published_by?: string | null
          version_number?: number
          waiver_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "waiver_versions_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waiver_versions_club_id_waiver_id_fkey"
            columns: ["club_id", "waiver_id"]
            isOneToOne: false
            referencedRelation: "waivers"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      waivers: {
        Row: {
          archived_at: string | null
          club_id: string
          created_at: string
          current_version_id: string | null
          id: string
          title: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          club_id: string
          created_at?: string
          current_version_id?: string | null
          id?: string
          title: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          club_id?: string
          created_at?: string
          current_version_id?: string | null
          id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "waivers_club_id_current_version_id_fkey"
            columns: ["club_id", "current_version_id"]
            isOneToOne: false
            referencedRelation: "waiver_versions"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "waivers_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      goalkeeper_season_totals: {
        Row: {
          clean_sheets: number | null
          club_id: string | null
          games_played: number | null
          goals_against: number | null
          mins: number | null
          player_id: string | null
          red: number | null
          saves: number | null
          season_id: string | null
          starts: number | null
          yellow: number | null
        }
        Relationships: [
          {
            foreignKeyName: "goalkeeper_season_stats_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goalkeeper_season_stats_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "goalkeeper_season_stats_club_id_season_id_fkey"
            columns: ["club_id", "season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      player_season_totals: {
        Row: {
          assists: number | null
          club_id: string | null
          fouls: number | null
          fouls_suffered: number | null
          games_played: number | null
          goals: number | null
          mins: number | null
          offsides: number | null
          player_id: string | null
          red: number | null
          season_id: string | null
          starts: number | null
          tackles: number | null
          yellow: number | null
        }
        Relationships: [
          {
            foreignKeyName: "player_season_stats_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_season_stats_club_id_player_id_fkey"
            columns: ["club_id", "player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "player_season_stats_club_id_season_id_fkey"
            columns: ["club_id", "season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
      signup_list: {
        Row: {
          active_hold_capture_before: string | null
          all_waivers_signed: boolean | null
          amount_cents: number | null
          amount_refunded_cents: number | null
          answers: Json | null
          cancelled_at: string | null
          cancelled_by: string | null
          club_id: string | null
          contact_email: string | null
          contact_email_normalized: string | null
          email_matched_signed_for_names: string[] | null
          form_capacity: number | null
          form_collect_payment: boolean | null
          form_id: string | null
          form_kind: string | null
          form_slug: string | null
          form_title: string | null
          has_active_hold: boolean | null
          has_email_matched_waiver: boolean | null
          participant_type: string | null
          payment_confirmed_at: string | null
          payment_confirmed_via: string | null
          payment_id: string | null
          payment_method_id: string | null
          payment_method_kind: string | null
          payment_method_label: string | null
          payment_provider: string | null
          payment_status: string | null
          price_label: string | null
          price_option_id: string | null
          signup_id: string | null
          spot_confirmed: boolean | null
          spot_confirmed_at: string | null
          submitted_at: string | null
          waiver_statuses: Json | null
          waivers_required_count: number | null
          waivers_signed_count: number | null
        }
        Relationships: [
          {
            foreignKeyName: "signups_club_id_fkey"
            columns: ["club_id"]
            isOneToOne: false
            referencedRelation: "clubs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signups_club_id_form_id_fkey"
            columns: ["club_id", "form_id"]
            isOneToOne: false
            referencedRelation: "forms"
            referencedColumns: ["club_id", "id"]
          },
          {
            foreignKeyName: "signups_club_id_price_option_id_fkey"
            columns: ["club_id", "price_option_id"]
            isOneToOne: false
            referencedRelation: "form_prices"
            referencedColumns: ["club_id", "id"]
          },
        ]
      }
    }
    Functions: {
      apply_connect_account_event: {
        Args: {
          p_charges_enabled: boolean
          p_club_id: string
          p_details_submitted: boolean
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_payload_digest: string
          p_payouts_enabled: boolean
          p_stripe_account_id: string
          p_stripe_created_at: string
        }
        Returns: Json
      }
      apply_provider_refund_event: {
        Args: {
          p_amount_refunded_cents: number
          p_club_id: string
          p_provider: string
          p_provider_event_id: string
          p_provider_payment_id: string
          p_release_spot?: boolean
        }
        Returns: Json
      }
      apply_registration_checkout_event: {
        Args: {
          p_amount_total: number
          p_checkout_session_id: string
          p_club_id: string
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_payload_digest: string
          p_payment_intent_id: string
          p_registration_id: string
          p_stripe_created_at: string
        }
        Returns: Json
      }
      apply_registration_connect_event: {
        Args: {
          p_charges_enabled: boolean
          p_club_id: string
          p_details_submitted: boolean
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_payload_digest: string
          p_payouts_enabled: boolean
          p_stripe_account_id: string
          p_stripe_created_at: string
        }
        Returns: Json
      }
      apply_registration_refund_event: {
        Args: {
          p_amount_refunded: number
          p_club_id: string
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_payload_digest: string
          p_payment_intent_id: string
          p_registration_id: string
          p_stripe_created_at: string
        }
        Returns: Json
      }
      apply_stripe_projection: {
        Args: {
          p_cancel_at_period_end: boolean
          p_club_id: string
          p_customer_id: string
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_grace_ends_at: string
          p_paid_through: string
          p_payload_digest: string
          p_price_id: string
          p_public_access: string
          p_status: string
          p_stripe_created_at: string
          p_subscription_id: string
        }
        Returns: Json
      }
      archive_form: {
        Args: {
          p_club_id: string
          p_expected_revision?: number
          p_form_id: string
          p_operation_id?: string
        }
        Returns: Json
      }
      attach_hero_video_poster: {
        Args: {
          p_club_id: string
          p_poster_asset_id: string
          p_video_guid: string
        }
        Returns: {
          outcome: string
          poster_attempts: number
          revision_after: string
          revision_before: string
        }[]
      }
      attach_registration_checkout: {
        Args: {
          p_checkout_created_at: string
          p_checkout_session_id: string
          p_club_id: string
          p_registration_id: string
        }
        Returns: undefined
      }
      cancel_signup: {
        Args: {
          p_club_id: string
          p_operation_id?: string
          p_signup_id: string
        }
        Returns: Json
      }
      close_form: {
        Args: {
          p_club_id: string
          p_expected_revision?: number
          p_form_id: string
          p_operation_id?: string
        }
        Returns: Json
      }
      club_access: {
        Args: { p_club_id: string }
        Returns: {
          admin: string
          public_site: string
          reason: string
        }[]
      }
      club_has_addon: {
        Args: { p_addon: string; p_club_id: string }
        Returns: boolean
      }
      club_public_access: {
        Args: { p_club_id: string }
        Returns: {
          billing_locked: boolean
          indexable: boolean
          public_site: string
        }[]
      }
      confirm_payment_attempt_captured: {
        Args: {
          p_club_id: string
          p_provider: string
          p_provider_checkout_id?: string
          p_provider_event_id?: string
          p_provider_payment_intent_id: string
        }
        Returns: Json
      }
      consume_hero_video_replace: {
        Args: { p_cap?: number; p_club_id: string }
        Returns: {
          allowed: boolean
          cap: number
          used: number
        }[]
      }
      consume_media_upload_reservation: {
        Args: {
          p_actor_id: string
          p_actual_size: number
          p_club_id: string
          p_staging_path: string
          p_upload_id: string
        }
        Returns: Json
      }
      create_payment_attempt: {
        Args: {
          p_capture_mode: string
          p_club_id: string
          p_environment: string
          p_expires_at: string
          p_method_id?: string
          p_provider: string
          p_provider_checkout_id: string
          p_signup_id: string
        }
        Returns: Json
      }
      create_pending_registration: {
        Args: {
          p_answers: Json
          p_club_id: string
          p_environment: string
          p_form_id: string
          p_participant_type: string
          p_price_option_id: string
          p_registrant_email: string
          p_status_token_hash: string
          p_waiver_accepted_at: string
        }
        Returns: string
      }
      create_waiver_request: {
        Args: {
          p_club_id: string
          p_expires_at: string
          p_operation_id?: string
          p_recipient_email: string
          p_signup_id?: string
          p_token_hash: string
          p_waiver_id: string
        }
        Returns: Json
      }
      expire_registration: {
        Args: { p_club_id: string; p_registration_id: string }
        Returns: undefined
      }
      finish_payment_provider_event: {
        Args: {
          p_event_id: string
          p_outcome: string
          p_provider: string
          p_rejection_code?: string
        }
        Returns: undefined
      }
      form_accepting: {
        Args: { p_club_id: string; p_form_id: string }
        Returns: boolean
      }
      get_club_runtime_access: { Args: { p_club_id: string }; Returns: string }
      hero_video_event: {
        Args: {
          p_cap: number
          p_club_id: string
          p_collection_id: string
          p_deadline_ms: number
          p_event: string
          p_expected: string[]
          p_expected_live: string
          p_failure_code: string
          p_library_id: string
          p_poster_asset_id?: string
          p_video_guid: string
        }
        Returns: {
          collection_id: string
          delete_guid: string
          outcome: string
          phase: string
          poster: string
          replace_counted: boolean
          revision_after: string
          revision_before: string
          used: number
        }[]
      }
      hero_video_replaces_today: {
        Args: { p_club_id: string }
        Returns: number
      }
      list_hero_video_pending: {
        Args: never
        Returns: {
          club_id: string
          collection_id: string
          deadline_at: string
          landed_at: string
          phase: string
          replace_counted: boolean
          started_at: string
          video_guid: string
        }[]
      }
      list_hero_video_poster_due: {
        Args: never
        Returns: {
          club_id: string
          poster_attempts: number
          video_guid: string
        }[]
      }
      load_about_editor: {
        Args: { p_club_id: string; p_operation_id?: string; p_page: string }
        Returns: Json
      }
      load_chick_fil_a_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_cinematic_contact_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_cinematic_injury_report_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_cinematic_news_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_cinematic_partners_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_cinematic_policy_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_contact_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_homepage: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_know_before_you_go_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_program_directory: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_program_page: {
        Args: {
          p_club_id: string
          p_operation_id?: string
          p_program_id?: string
        }
        Returns: Json
      }
      load_robinson_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_season_membership_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_shop_page: {
        Args: { p_club_id: string; p_operation_id?: string; p_surface: string }
        Returns: Json
      }
      load_stadium_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_tickets_editor: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      load_tryouts_page: {
        Args: { p_club_id: string; p_operation_id?: string }
        Returns: Json
      }
      lookup_hero_video_pending: {
        Args: { p_video_guid: string }
        Returns: {
          club_id: string
          collection_id: string
          deadline_at: string
          failure_code: string
          landed_at: string
          phase: string
          replace_counted: boolean
          started_at: string
        }[]
      }
      mark_free_registration_paid: {
        Args: { p_club_id: string; p_registration_id: string }
        Returns: undefined
      }
      mark_payment_attempt_capturing: {
        Args: { p_attempt_id: string; p_club_id: string }
        Returns: Json
      }
      mark_signup_payment_paid: {
        Args: {
          p_club_id: string
          p_method_id?: string
          p_operation_id?: string
          p_reason?: string
          p_signup_id: string
        }
        Returns: Json
      }
      mark_signup_payment_refunded: {
        Args: {
          p_amount_refunded_cents: number
          p_club_id: string
          p_operation_id?: string
          p_provider_event_id?: string
          p_reason?: string
          p_release_spot?: boolean
          p_signup_id: string
        }
        Returns: Json
      }
      media_orphan_sweep_scan: { Args: { p_grace?: string }; Returns: Json }
      media_usage: { Args: { p_club_id: string }; Returns: Json }
      publish_form: {
        Args: {
          p_club_id: string
          p_expected_revision?: number
          p_form_id: string
          p_operation_id?: string
        }
        Returns: Json
      }
      publish_waiver_version: {
        Args: {
          p_body: string
          p_club_id: string
          p_operation_id?: string
          p_title: string
          p_waiver_id: string
        }
        Returns: Json
      }
      purge_archived_club: {
        Args: {
          p_actor_id: string
          p_club_id: string
          p_confirmation: string
          p_export_id: string
        }
        Returns: Json
      }
      read_hero_video_pending: {
        Args: { p_club_id: string }
        Returns: {
          collection_id: string
          deadline_at: string
          failure_code: string
          landed_at: string
          phase: string
          replace_counted: boolean
          revision_after: string
          revision_before: string
          started_at: string
          updated_at: string
          video_guid: string
        }[]
      }
      record_page_event: {
        Args: { p_club_id: string; p_payload: string; p_signature: string }
        Returns: string
      }
      record_payment_attempt_authorized: {
        Args: {
          p_capture_before: string
          p_club_id: string
          p_provider: string
          p_provider_checkout_id: string
          p_provider_event_id?: string
          p_provider_payment_intent_id: string
        }
        Returns: Json
      }
      record_payment_provider_event: {
        Args: {
          p_club_id: string
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_occurred_at: string
          p_payload_digest: string
          p_provider: string
        }
        Returns: Json
      }
      record_stripe_rejection: {
        Args: {
          p_club_id: string
          p_environment: string
          p_event_id: string
          p_event_type: string
          p_payload_digest: string
          p_rejection_code: string
          p_stripe_created_at: string
        }
        Returns: undefined
      }
      registration_form_accepting: {
        Args: { p_club_id: string; p_form_id: string }
        Returns: boolean
      }
      release_payment_attempt: {
        Args: {
          p_club_id: string
          p_outcome: string
          p_provider: string
          p_provider_checkout_id?: string
          p_provider_event_id?: string
          p_provider_payment_intent_id?: string
          p_reason?: string
        }
        Returns: Json
      }
      reserve_media_upload: {
        Args: {
          p_actor_id: string
          p_claimed_size: number
          p_club_id: string
          p_kind: string
          p_staging_path: string
          p_surface: string
          p_upload_id: string
        }
        Returns: Json
      }
      resolve_verified_tenant: {
        Args: { p_environment: string; p_hostname: string }
        Returns: {
          id: string
          lifecycle: string
          public_access: string
          slug: string
        }[]
      }
      restore_form_snapshot: {
        Args: {
          p_club_id: string
          p_expected_revision?: number
          p_form_id: string
          p_operation_id?: string
          p_target_revision: number
        }
        Returns: Json
      }
      retire_unreferenced_homepage_upload: {
        Args: { p_asset_id: string; p_club_id: string }
        Returns: Json
      }
      retire_unreferenced_media_asset: {
        Args: { p_actor_id: string; p_asset_id: string; p_club_id: string }
        Returns: Json
      }
      revert_hero_video: {
        Args: {
          p_club_id: string
          p_expected_live: string
          p_target_guid: string
        }
        Returns: {
          live_guid: string
          outcome: string
          previous_guid: string
          revision_after: string
          revision_before: string
        }[]
      }
      rollup_page_telemetry: { Args: { p_days?: number }; Returns: Json }
      run_billing_lifecycle: {
        Args: {
          p_now: string
          p_reconciliation_enabled: boolean
          p_suspension_enabled: boolean
        }
        Returns: Json
      }
      save_about_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_chick_fil_a_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_cinematic_contact_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_cinematic_injury_report_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_cinematic_news_article: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_cinematic_partners_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_cinematic_policy_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_club_payment_method: {
        Args: { p_club_id: string; p_operation_id?: string; p_request: Json }
        Returns: Json
      }
      save_contact_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_form: {
        Args: { p_club_id: string; p_operation_id?: string; p_request: Json }
        Returns: Json
      }
      save_homepage: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_know_before_you_go_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_program_directory: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_program_page: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_robinson_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_season_membership_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_shop_page: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_stadium_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_tickets_editor: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      save_tryouts_page: {
        Args: { p_club_id: string; p_request: Json }
        Returns: Json
      }
      set_public_page_visibility: {
        Args: { p_club_id: string; p_page_key: string; p_visible: boolean }
        Returns: Json
      }
      sign_waiver: {
        Args: {
          p_club_id: string
          p_request_token_hash?: string
          p_signed_for_name?: string
          p_signer_email: string
          p_signup_id?: string
          p_typed_name: string
          p_waiver_id: string
          p_waiver_version_id: string
        }
        Returns: Json
      }
      submit_signup: {
        Args: {
          p_answers: Json
          p_club_id: string
          p_contact_email: string
          p_form_id: string
          p_inline_waivers?: Json
          p_participant_type: string
          p_price_option_id: string
          p_status_token_hash: string
          p_submission_id: string
        }
        Returns: Json
      }
      swap_hero_video: {
        Args: {
          p_club_id: string
          p_expected_live: string
          p_library_id: string
          p_new_guid: string
          p_poster_asset_id?: string
        }
        Returns: {
          deletable_guid: string
          live_guid: string
          outcome: string
          poster: string
          previous_guid: string
          revision_after: string
          revision_before: string
        }[]
      }
      sweep_page_telemetry: { Args: { p_max_events?: number }; Returns: Json }
      undo_mark_signup_payment_paid: {
        Args: {
          p_club_id: string
          p_operation_id?: string
          p_reason?: string
          p_signup_id: string
        }
        Returns: Json
      }
      waive_signup_payment: {
        Args: {
          p_club_id: string
          p_operation_id?: string
          p_reason?: string
          p_signup_id: string
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  onzio: {
    Enums: {},
  },
} as const

