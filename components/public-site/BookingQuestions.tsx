"use client";

import type { AnswerValue, BookingQuestion } from "@/lib/bookingQuestions";

export type AnswerMap = Record<string,AnswerValue>;

export default function BookingQuestions({questions,answers,onChange,disabled}: {
  questions: BookingQuestion[];
  answers: AnswerMap;
  onChange: (id:string,value:AnswerValue)=>void;
  disabled: boolean;
}) {
  if (!questions.length) return null;
  const fieldStyle = {width:"100%",padding:"13px",borderRadius:"12px",border:"1px solid #d9cec8",fontSize:"15px"};
  return <section aria-labelledby="booking-questions-heading" style={{marginTop:24}}>
    <h3 id="booking-questions-heading" style={{fontSize:20,marginBottom:16}}>A few details about your visit</h3>
    {questions.map(q=>{
      const answer=answers[q.id];
      const label=q.label+(q.required?" *":" (optional)");
      const inputId="booking-question-"+q.id;
      if(q.type==="SHORT_TEXT"||q.type==="LONG_TEXT"){
        const props={id:inputId,value:typeof answer==="string"?answer:"",onChange:(event:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>onChange(q.id,event.target.value),maxLength:q.type==="SHORT_TEXT"?250:2000,required:q.required,disabled,style:fieldStyle};
        return <div key={q.id} style={{marginBottom:16}}>
          <label htmlFor={inputId} style={{display:"block",fontWeight:600,marginBottom:7}}>{label}</label>
          {q.type==="SHORT_TEXT"?<input type="text" {...props}/>:<textarea rows={3} {...props}/>}
        </div>;
      }
      const options=q.type==="YES_NO"?["Yes","No"]:q.options;
      return <fieldset key={q.id} disabled={disabled} style={{border:0,padding:0,margin:"0 0 16px",minWidth:0}}>
        <legend style={{fontWeight:600,marginBottom:8}}>{label}</legend>
        {options.map((option,i)=>{
          const multi=q.type==="MULTI_CHOICE";
          const value=q.type==="YES_NO"?i===0:option;
          const checked=multi?Array.isArray(answer)&&answer.includes(option):answer===value;
          return <label key={i} style={{display:"flex",alignItems:"center",gap:10,padding:"8px 0",cursor:"pointer",overflowWrap:"anywhere"}}>
            <input type={multi?"checkbox":"radio"} name={inputId} checked={checked}
              onChange={e=>{
                if(multi) {
                  const values=Array.isArray(answer)?answer:[];
                  onChange(q.id,e.target.checked?[...values,option]:values.filter(v=>v!==option));
                } else onChange(q.id,value);
              }} />
            {option}
          </label>;
        })}
        {!q.required && q.type!=="MULTI_CHOICE" && answer!==undefined &&
          <button type="button" onClick={()=>onChange(q.id,"")} style={{background:"none",border:0,padding:0,textDecoration:"underline",cursor:"pointer"}}>Clear answer</button>}
      </fieldset>;
    })}
  </section>;
}
