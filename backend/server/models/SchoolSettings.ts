import mongoose, { Schema, Document } from 'mongoose';

export interface ISchoolSettings extends Document {
  school_name: string;
  short_name: string;
  slogan: string;
  location: string;
  google_maps_code: string;
  google_maps_embed_query: string;
  phone: string;
  alt_phone: string;
  email: string;
  admission_email: string;
  affiliation: string;
  registration_info: string;
  school_timings_summer: string;
  school_timings_winter: string;
  principal_name: string;
  principal_message: string;
  about_text: string;
  mission: string;
  vision: string;
  core_values: string[];
  social_facebook: string;
  social_whatsapp: string;
  hero_badge: string;
  hero_title: string;
  hero_subtitle: string;
  created_at: Date;
  updated_at: Date;
}

const SchoolSettingsSchema = new Schema<ISchoolSettings>(
  {
    school_name: { type: String, default: 'Shawan School and College' },
    short_name: { type: String, default: 'Shawan School & College' },
    slogan: { type: String, default: 'Excellence in Education, Character and Faith' },
    location: { type: String, default: '4X48+MRH, Rangpur Road, Paharpur, Dera Ismail Khan, Khyber Pakhtunkhwa, Pakistan' },
    google_maps_code: { type: String, default: '4X48+MRH Paharpur' },
    google_maps_embed_query: { type: String, default: 'Rangpur Road, Paharpur, Dera Ismail Khan' },
    phone: { type: String, default: '+92 300 1234567' },
    alt_phone: { type: String, default: '+92 301 7654321' },
    email: { type: String, default: 'info@shawanschool.edu.pk' },
    admission_email: { type: String, default: 'admissions@shawanschool.edu.pk' },
    affiliation: { type: String, default: 'BISE Dera Ismail Khan (Board of Intermediate and Secondary Education)' },
    registration_info: { type: String, default: 'Registered with Directorate of Elementary & Secondary Education KPK' },
    school_timings_summer: { type: String, default: 'Monday - Saturday: 7:30 AM - 1:30 PM (Friday: 7:30 AM - 12:00 PM)' },
    school_timings_winter: { type: String, default: 'Monday - Saturday: 8:00 AM - 2:00 PM (Friday: 8:00 AM - 12:00 PM)' },
    principal_name: { type: String, default: 'Prof. Muhammad Asif Khan' },
    principal_message: { type: String, default: 'Welcome to Shawan School and College Paharpur. We are dedicated to providing premier education, nurturing leadership, and instilling noble values in our students.' },
    about_text: { type: String, default: 'Shawan School and College is a premier academic institution in Paharpur, D.I. Khan, providing quality preschool to higher secondary education.' },
    mission: { type: String, default: 'To empower students with critical thinking, ethical grounding, and academic prowess to serve Pakistan and the global community.' },
    vision: { type: String, default: 'To be the benchmark center of academic excellence, character building, and innovation in Southern Khyber Pakhtunkhwa.' },
    core_values: { type: [String], default: ['Academic Excellence', 'Integrity & Faith', 'Discipline', 'Respect', 'Community Service'] },
    social_facebook: { type: String, default: 'https://facebook.com/shawanschoolpaharpur' },
    social_whatsapp: { type: String, default: '+923001234567' },
    hero_badge: { type: String, default: 'Admissions Open for Session 2026-2027 | Playgroup to Grade XII' },
    hero_title: { type: String, default: 'Inspiring Minds, Building Leaders of Tomorrow' },
    hero_subtitle: { type: String, default: 'Premier English-Medium Education in Paharpur, Dera Ismail Khan' },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const SchoolSettingsModel = (mongoose.models.SchoolSettings as mongoose.Model<ISchoolSettings>) || mongoose.model<ISchoolSettings>('SchoolSettings', SchoolSettingsSchema);
